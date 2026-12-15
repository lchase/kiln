import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { LoadedKilnConfig } from "./config.js";
import {
  answerJob,
  answerThread,
  cancelJob,
  cancelQueuedJobs,
  holdJob,
  prioritizeJob,
  releaseJob,
  removeJob,
  retryJob,
  reviseJob,
  ThreadActionError,
  type ThreadAction,
} from "./driver.js";
import type { KilnHost, PullRequestViewEntry } from "./host.js";

/**
 * Every button that takes the action lock. Each runs sync `observe`, `git` and `yak`, and waits up to 15 s
 * on `tick.lock` with a blocking sleep, so none may run on the thread that serves pages.
 */
export type ActionRequest =
  | { kind: "answer"; jobId: string; choice: "approve" | "reject" }
  | { kind: "revise"; jobId: string; note: string }
  | { kind: "retry"; jobId: string }
  | { kind: "cancel"; jobId: string }
  | { kind: "remove"; jobId: string }
  | { kind: "queue"; jobId: string; action: "next" | "hold" | "release" }
  | { kind: "thread"; jobId: string; threadId: string; action: ThreadAction; note: string }
  | { kind: "cancel-queued"; repo?: string; workflow?: string };

/** What the action returned, or why it failed. `status` is set only when the driver chose the HTTP status itself. */
export type ActionReply = { ok: unknown } | { error: { message: string; status?: number } };

/** Run one action in this process. The worker calls it. */
export function performAction(config: LoadedKilnConfig, request: ActionRequest, host: KilnHost): ActionReply {
  try {
    return { ok: dispatch(config, request, host) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: { message, ...(error instanceof ThreadActionError ? { status: error.status } : {}) } };
  }
}

function dispatch(config: LoadedKilnConfig, request: ActionRequest, host: KilnHost): unknown {
  switch (request.kind) {
    case "answer":
      return answerJob(config, request.jobId, request.choice, host);
    case "revise":
      return reviseJob(config, request.jobId, request.note, host);
    case "retry":
      return retryJob(config, request.jobId, host);
    case "cancel":
      return cancelJob(config, request.jobId, host);
    case "remove":
      return removeJob(config, request.jobId, host);
    case "queue":
      return (request.action === "next" ? prioritizeJob : request.action === "hold" ? holdJob : releaseJob)(config, request.jobId, host);
    case "thread":
      return answerThread(config, request.jobId, { threadId: request.threadId, action: request.action, note: request.note }, host);
    case "cancel-queued":
      return cancelQueuedJobs(config, { ...(request.repo ? { repo: request.repo } : {}), ...(request.workflow ? { workflow: request.workflow } : {}) }, host);
  }
}

/** Where an action runs. `kiln serve` forks a child; `performAction` is the in-process form of the same call. */
export interface ActionRunner {
  run(config: LoadedKilnConfig, request: ActionRequest): Promise<ActionReply>;
}

export interface WorkerRequest {
  config: LoadedKilnConfig;
  request: ActionRequest;
  /** The server's pull request states, so the child never asks gh for one. */
  views: [string, PullRequestViewEntry][];
  /** Read only from `views`. False when serve runs no ticks to fill them. */
  stale: boolean;
}

/** 15 s waiting for the tick lock, up to 20 s in `yak cancel`, and margin. */
export const ACTION_TIMEOUT_MS = 60_000;

export interface ForkRunner extends ActionRunner {
  /** Kill every child still running, so a stopping serve leaves none holding the lock. */
  killAll(): void;
}

export function forkRunner(options: { views: () => [string, PullRequestViewEntry][]; stale: () => boolean; timeoutMs?: number }): ForkRunner {
  const children = new Set<ChildProcess>();
  return {
    run(config, request) {
      return new Promise<ActionReply>((resolve) => {
        let child: ChildProcess;
        try {
          child = fork(fileURLToPath(new URL("./action-worker.js", import.meta.url)), [], { serialization: "advanced" });
        } catch (error) {
          resolve({ error: { message: error instanceof Error ? error.message : String(error), status: 500 } });
          return;
        }
        children.add(child);
        let settled = false;
        const finish = (reply: ActionReply): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          children.delete(child);
          resolve(reply);
        };
        const timer = setTimeout(() => {
          child.kill("SIGTERM");
          finish({ error: { message: "The action timed out.", status: 500 } });
        }, options.timeoutMs ?? ACTION_TIMEOUT_MS);
        child.once("message", (reply: ActionReply) => finish(reply));
        child.once("error", (error) => finish({ error: { message: error.message, status: 500 } }));
        child.once("exit", () => finish({ error: { message: "The action stopped before it answered.", status: 500 } }));
        const message: WorkerRequest = { config, request, views: options.views(), stale: options.stale() };
        child.send(message);
      });
    },
    killAll() {
      for (const child of children) child.kill("SIGTERM");
    },
  };
}
