import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { newestActivity } from "./activity.js";
import { formatStepUsage } from "./job-view.js";
import { readStepUsage, type StepUsage } from "./step-usage.js";
import { AUTH_FAILED_LINE } from "./auth.js";
import { launchBlockLabel, type LaunchBlock } from "./events.js";
import { readBoardFiles, readReviewRounds, type BoardFile, type BoardReviewRound } from "./board.js";
import { feedbackRoundText, type FeedbackRound } from "./feedback.js";
import { INVESTIGATION_WORKFLOW } from "./findings.js";
import {
  inFlightCount,
  isDone,
  isLanded,
  jobState,
  launchOrder,
  type Action,
  type FailureReason,
  type Observation,
  type ObservedGate,
  type ObservedJob,
} from "./reconcile.js";
import type { ReliabilityNote } from "./reliability.js";
import type { JobState } from "./schemas.js";

export interface LaunchReport {
  jobId: string;
  repo: string;
  output: string;
  /** Set when this launch is an automatic or manual retry of a recorded failure. */
  retry?: boolean;
  /** A pull-request fix. The line in the tick report says `fix`, not `launch`. */
  kind?: "fix";
  /** Config refused the launch. The line says `blocked`. Not a failure. */
  blocked?: boolean;
}

export interface DeliverReport {
  jobId: string;
  repo: string;
  ok: boolean;
  detail: string;
}

export interface FindingsReport {
  jobId: string;
  status: "wrote" | "missing";
  path?: string;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Absolute path of the yak CLI, from the installed package's `bin.yak`. */
export function yakCliPath(): string {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve("@lchase/yak/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    bin?: string | Record<string, string>;
  };
  const relative = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.yak;
  if (!relative) {
    throw new Error(`${pkgPath} has no "yak" bin.`);
  }
  return join(dirname(pkgPath), relative);
}

export function yakInvocation(subcommand: "resume" | "cancel", runId: string): string {
  return `${shellQuote(process.execPath)} ${shellQuote(yakCliPath())} ${subcommand} ${shellQuote(runId)}`;
}

/** One variant of the command that answers an open gate and continues the run. */
export function gateAnswerCommand(
  checkout: string,
  runId: string,
  gate: ObservedGate,
  choice: string,
  title?: string,
  /** Reaches steps that run after the gate, such as `post-result`. Values are shell-quoted. */
  env: Record<string, string> = {},
): string {
  const pendingDir = shellQuote(`.runs/${runId}/pending`);
  const answerFile = shellQuote(`.runs/${runId}/pending/${gate.stepId}.answer.json`);
  const field = gate.answerField ?? "decision";
  const answer = JSON.stringify({ [field]: choice });
  const assigns = [...(title ? [["KILN_TASK_TITLE", title]] : []), ...Object.entries(env)];
  const prefix = assigns.map(([name, value]) => `${name}=${shellQuote(value)} `).join("");
  return `cd ${shellQuote(checkout)} && mkdir -p ${pendingDir} && printf '%s\\n' ${shellQuote(answer)} > ${answerFile} && ${prefix}${yakInvocation("resume", runId)}`;
}

export type StatusState = JobState | "invalid";

export type StepPhase = "done" | "current" | "pending" | "failed";

export interface StepProgress {
  id: string;
  phase: StepPhase;
}

export interface StepEvent {
  t: "step.started" | "step.completed" | "step.failed";
  stepId: string;
  detail?: string;
  /** Yak `step.failed` `failure.reason`, when the event had one. */
  failureReason?: string;
}

/**
 * Mark a workflow's leaf steps from yak journal events.
 * A later `step.started` reopens a step that already completed (the next loop round).
 * Events whose id is not in the plan are ignored when the plan is non-empty,
 * so a loop container does not sit beside its body. An empty plan uses
 * first-seen event order.
 */
export function stepProgress(plan: string[], events: StepEvent[]): StepProgress[] {
  const order = [...plan];
  const phase = new Map<string, StepPhase>();
  for (const id of order) phase.set(id, "pending");
  for (const event of events) {
    if (!event.stepId) continue;
    if (!phase.has(event.stepId)) {
      if (plan.length > 0) continue;
      order.push(event.stepId);
      phase.set(event.stepId, "pending");
    }
    if (event.t === "step.started") phase.set(event.stepId, "current");
    else if (event.t === "step.completed") phase.set(event.stepId, "done");
    else if (event.t === "step.failed") phase.set(event.stepId, "failed");
  }
  return order.map((id) => ({ id, phase: phase.get(id) ?? "pending" }));
}

/** Detail of the latest step that failed and has not started or completed since. */
export function latestStepFailure(events: StepEvent[]): string | undefined {
  const settled = new Set<string>();
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.t === "step.started" || event.t === "step.completed") {
      settled.add(event.stepId);
      continue;
    }
    if (event.t === "step.failed" && !settled.has(event.stepId) && event.detail) return event.detail;
  }
  return undefined;
}

/**
 * Detail of the latest unresolved step whose yak reason is `sandbox-error`.
 * The `(sandbox-error)` suffix formatFailure adds is stripped.
 */
export function sandboxFailureDetail(events: StepEvent[]): string | undefined {
  const settled = new Set<string>();
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.t === "step.started" || event.t === "step.completed") {
      settled.add(event.stepId);
      continue;
    }
    if (event.t !== "step.failed" || settled.has(event.stepId) || event.failureReason !== "sandbox-error") continue;
    const text = (event.detail ?? "").replace(/\s*\(sandbox-error\)\s*$/, "").trim();
    return text || "The sandbox could not run this step.";
  }
  return undefined;
}

export interface StatusArtifactView {
  name: string;
  summary: string;
}

export interface StatusGateView {
  stepId: string;
  /** First line, the same text `kiln status` prints. */
  prompt: string;
  /** Full gate text yak stored, when the request has it. */
  rendered?: string;
  choices: string[];
  artifacts: StatusArtifactView[];
  reviews: StatusArtifactView[];
}

export interface StatusDependency {
  jobId: string;
  state: StatusState | "missing";
  /** Set when `kiln status` prints a blocked-on line for this dependency. */
  blockedDetail?: string;
}

/**
 * One job, as `kiln status` derives it. Nothing here is stored.
 * The CLI prints it; `kiln serve` renders the same object.
 */
export interface StatusJobView {
  jobId: string;
  title: string;
  repo: string;
  workflow: string;
  state: StatusState;
  dependsOn: StatusDependency[];
  stack: boolean;
  source?: { kind: string; ref: string };
  runId?: string;
  /**
   * Branch status prints for `done`, `in-review`, or a feedback hold.
   * `deliver=pr` uses the remote name. Otherwise `yak/<run-id>`.
   */
  branch?: string;
  /** Repo delivery mode, when the job's repo is known. */
  deliver?: "local" | "pr";
  prUrl?: string;
  prNumber?: number;
  logPath?: string;
  specPath?: string;
  /** Absolute path of the approved findings file. Set for an investigation once that file exists. */
  findingsPath?: string;
  /** Set when an approved review draft could not be posted. The gate is still open. */
  reviewPostError?: string;
  /** GitHub URL of the COMMENT review Kiln posted for this draft. */
  reviewUrl?: string;
  launchFailed: boolean;
  launchError?: string;
  /** Set while a config precondition is refusing launch. The state stays `queued`. */
  launchBlock?: LaunchBlock;
  /** `kiln hold`. The state stays queued, blocked, or failed; it never launches or retries. */
  held?: boolean;
  /** 1-based place in launch order (`kiln queue`). Omitted once the job has started. */
  queuePosition?: number;
  /** Why the job sits there: `ready`, `moved to front`, `held`, `waits for <job>`, `retries at <time>`. */
  queueReason?: string;
  /** Recorded attempts. `0` when the job has no attempt ledger. */
  attemptCount: number;
  /** Configured budget. The board prints `attempt N/M`. */
  maxAttempts: number;
  lastFailureReason?: FailureReason;
  /** Fingerprint breaker or attempt cap. A person can retry. */
  stopReason?: "fingerprint" | "attempt-cap";
  /** Pause or the daily dollar cap. New runs are not starting. */
  waitReason?: string;
  /** ISO time the next automatic retry becomes due. */
  nextRetryAt?: string;
  /** Set when `<kilnDir>/attempts/<id>.json` cannot be parsed. Automatic retry stays off. */
  ledgerError?: string;
  deliveryError?: string;
  viewError?: string;
  invalidReason?: string;
  prPending: boolean;
  prClosedUnmerged: boolean;
  noReadableApproval: boolean;
  /** The cancel line status prints for a dead run, without the leading indent. */
  cancelCommand?: string;
  gates: StatusGateView[];
  canApprove: boolean;
  canReject: boolean;
  /** The gate can be sent back with a note. */
  canRevise: boolean;
  /** Leaf steps with phases taken from yak run events. Empty when the workflow has no steps. */
  steps: StepProgress[];
  /**
   * Latest activity stall detection uses: the later of the run journal
   * (event time or journal mtime, folded with the log mtime) and the launch
   * log mtime. ISO. Omitted when neither exists. `lastActivityAt` is a
   * different clock: the newest session activity event.
   */
  stallActivityAt?: string;
  /** Job file `createdAt`. */
  createdAt?: string;
  /** Yak `run.started` time. */
  startedAt?: string;
  /** Yak `run.finished` time. */
  finishedAt?: string;
  /** Last lines of the launch log. */
  logTail?: string;
  /** Time of the newest session activity event. Absent until a phase writes output. */
  lastActivityAt?: string;
  /** Newest agent note (redacted, one line) and its time. Absent until the agent writes one. */
  latestNote?: string;
  latestNoteAt?: string;
  /** Worktree diff stat, or the build summary when the tree is clean. */
  diffSummary?: string;
  /** Latest open step failure, from a `step.failed` event. */
  failureDetail?: string;
  /** Set when an unresolved step failed with yak reason `sandbox-error`. */
  sandboxError?: string;
  /** This job's agent steps run in the Docker sandbox. */
  sandboxed?: boolean;
  /** One row per review iteration. Unsuffixed `security.json` is round 1. */
  rounds?: BoardReviewRound[];
  /** Pull request feedback rounds. Separate from the factory reviewer rounds. */
  feedbackRounds?: FeedbackRound[];
  /** Set when the job is needs-human because feedback is exhausted or ambiguous, or conflict rounds ran out. */
  feedbackReason?:
    | "feedback-exhausted"
    | "feedback-ambiguous"
    | "feedback-no-change"
    | "feedback-needs-you"
    | "pr-conflict";
  /** The pull request conflicts with its base. Kiln is fixing it, or the rounds ran out. */
  prConflict?: { base: string; files: string[] };
  /** `<kilnDir>/feedback/<id>.json` could not be parsed. */
  feedbackLedgerError?: string;
  /** Spec, build, decision, reviews, and the gate, for the console drawer. */
  files?: BoardFile[];
  /** Valid jobs whose `dependsOn` names this one. Remove is refused while any exist. */
  dependents?: string[];
  /** Model and usage per step of the current run, from its session files. Absent when no step has any. */
  stepUsage?: StepUsage[];
}

export interface StatusView {
  jobs: StatusJobView[];
}

/**
 * Derived state for every job, or for one id.
 * Throws `No job <id>` when that id is not on disk, same as `kiln status`.
 */
export function statusView(observation: Observation, jobId?: string, now = new Date()): StatusView {
  const selected = jobId ? observation.jobs.filter((job) => job.jobId === jobId) : observation.jobs;
  if (jobId && selected.length === 0) {
    throw new Error(`No job ${jobId}.`);
  }
  const queue = new Map(
    launchOrder(observation, now).map((entry, index) => [entry.job.jobId, { queuePosition: index + 1, queueReason: entry.reason }]),
  );
  return {
    jobs: selected.map((job) => {
      const view = toStatusJob(job, observation);
      const place = job.error ? undefined : queue.get(job.jobId);
      return { ...view, ...(place && job.held ? { held: true } : {}), ...(place ?? {}) };
    }),
  };
}

/** `steps`: also print one `step <id> …` line per step usage entry (`kiln status <jobId>`). */
export function renderStatus(view: StatusView, options: { steps?: boolean } = {}): string {
  if (view.jobs.length === 0) return "no jobs\n";
  const lines: string[] = [];
  for (const job of view.jobs) {
    lines.push(statusHeader(job));
    if (job.state === "invalid") continue;
    for (const detail of statusDetails(job)) lines.push(`  ${detail}`);
    if (options.steps) for (const usage of job.stepUsage ?? []) lines.push(`  step ${usage.stepId} ${formatStepUsage({ ...usage, ...(usage.usd !== undefined ? { costUsd: usage.usd } : {}) })}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Extra lines `kiln status` prints under the job header, without the indent. */
export function statusDetails(job: StatusJobView): string[] {
  const lines: string[] = [];
  if (job.source) lines.push(`source ${job.source.kind} ${job.source.ref}`);
  if (job.findingsPath) lines.push(`findings ${job.findingsPath}`);
  else if (job.workflow === INVESTIGATION_WORKFLOW && job.state === "done") lines.push("findings missing");
  if (job.reviewUrl) lines.push(`review ${job.reviewUrl}`);
  if (job.reviewPostError) lines.push(job.reviewPostError);
  if (job.prPending) lines.push("pull request not opened yet");
  if (job.state === "failed" && job.deliveryError) lines.push(job.deliveryError);
  if (job.state === "failed" && job.prClosedUnmerged && job.prNumber) {
    lines.push(`pull request #${job.prNumber} was closed without merging`);
  }
  if (job.viewError && (job.state === "in-review" || job.state === "done")) {
    lines.push(`could not read pull request: ${job.viewError}`);
  }
  if (job.state === "failed" && job.launchFailed && job.logPath) lines.push(`log ${job.logPath}`);
  if (job.state === "failed" && job.launchError) lines.push(job.launchError);
  if (job.launchBlock) lines.push(launchBlockLabel(job.launchBlock));
  if (job.held) lines.push("held");
  if (job.sandboxError && (job.state === "failed" || job.state === "dead" || job.state === "needs-human")) {
    lines.push(`sandbox ${job.sandboxError}`);
  }
  if (job.sandboxed) lines.push("sandbox on");
  if (job.ledgerError) lines.push(job.ledgerError);
  if (job.feedbackLedgerError) lines.push(job.feedbackLedgerError);
  if ((job.feedbackRounds?.length ?? 0) > 0) lines.push(`feedback ${job.feedbackRounds?.length}`);
  if (job.state === "needs-human" && job.feedbackReason) lines.push(`reason ${job.feedbackReason}`);
  if (job.stopReason) lines.push(`reason ${job.stopReason}`);
  if (job.waitReason) lines.push(job.waitReason);
  if (job.attemptCount > 0) lines.push(`attempts ${job.attemptCount}`);
  if (job.lastFailureReason) lines.push(`reason ${job.lastFailureReason}`);
  if (job.lastFailureReason === "auth-failed") lines.push(AUTH_FAILED_LINE);
  if (job.nextRetryAt) lines.push(`next retry ${job.nextRetryAt}`);
  if ((job.state === "dead" || job.stopReason) && job.attemptCount > 0 && job.gates.length === 0) {
    lines.push(`retry: kiln retry ${job.jobId}`);
  }
  if (job.noReadableApproval) lines.push("no readable approval decision");
  if (job.cancelCommand) lines.push(job.cancelCommand);
  if (job.state === "blocked") {
    for (const dep of job.dependsOn) {
      if (dep.blockedDetail) lines.push(dep.blockedDetail);
    }
  }
  if (job.state === "needs-human") {
    for (const gate of job.gates) {
      lines.push(`gate ${gate.stepId}: ${gate.prompt}`);
      if (gate.choices.includes("approve")) lines.push(`approve: kiln approve ${job.jobId}`);
      if (gate.choices.includes("reject")) lines.push(`reject: kiln reject ${job.jobId}`);
      if (gate.choices.includes("approve") || gate.choices.includes("revise")) {
        lines.push(`revise: kiln revise ${job.jobId} --note <text>`);
      }
    }
  }
  return lines;
}

function statusHeader(job: StatusJobView): string {
  if (job.state === "invalid") return `${job.jobId}  invalid: ${job.invalidReason ?? "invalid"}`;
  const run = job.runId ? `  run ${job.runId}` : "";
  const branch = job.branch ? `  branch ${job.branch}` : "";
  const pr =
    job.prUrl && (job.state === "in-review" || job.state === "done" || job.state === "failed")
      ? `  pr ${job.prUrl}`
      : "";
  return `${job.jobId}  ${job.repo}  ${job.workflow}  ${job.state}${run}${branch}${pr}`;
}

function toStatusJob(job: ObservedJob, observation: Observation): StatusJobView {
  const stallAt = stallStamp(job);
  if (job.error) {
    return {
      jobId: job.jobId,
      title: job.title,
      repo: job.repo,
      workflow: job.workflow,
      state: "invalid",
      dependsOn: dependencyViews(job, observation),
      stack: job.stack === true,
      ...(job.source ? { source: { kind: job.source.kind, ref: job.source.ref } } : {}),
      ...(job.specPath ? { specPath: job.specPath } : {}),
      ...(job.logPath ? { logPath: job.logPath } : {}),
      ...(job.findingsPath ? { findingsPath: job.findingsPath } : {}),
      ...(job.reviewPostError ? { reviewPostError: job.reviewPostError } : {}),
      ...(job.reviewUrl ? { reviewUrl: job.reviewUrl } : {}),
      launchFailed: job.launchFailed,
      attemptCount: job.attemptCount ?? 0,
      maxAttempts: job.attemptCap ?? observation.maxAttempts,
      ...(job.lastFailureReason ? { lastFailureReason: job.lastFailureReason } : {}),
      ...(job.nextRetryAt ? { nextRetryAt: job.nextRetryAt } : {}),
      invalidReason: job.error,
      prPending: false,
      prClosedUnmerged: false,
      noReadableApproval: false,
      gates: [],
      canApprove: false,
      canReject: false,
      canRevise: false,
      steps: progressFor(job),
      ...(stallAt ? { stallActivityAt: stallAt } : {}),
      ...(job.deliver ? { deliver: job.deliver } : {}),
      ...(job.createdAt ? { createdAt: job.createdAt } : {}),
      ...(job.logTail ? { logTail: job.logTail } : {}),
      ...activityStamp(job),
      ...boardFields(job),
      ...dependentsField(job, observation),
    };
  }

  const state = jobState(job, observation);
  const feedbackReason = job.feedbackExhausted
    ? job.prConflict
      ? "pr-conflict"
      : job.feedbackRounds?.at(-1)?.outcome === "unchanged"
        ? "feedback-no-change"
        : job.feedbackRounds?.at(-1)?.outcome === "answered"
          ? "feedback-needs-you"
          : "feedback-exhausted"
    : job.feedbackAmbiguous
      ? "feedback-ambiguous"
      : undefined;
  const gates =
    state === "needs-human" && job.run && !feedbackReason && !job.stopReason ? job.run.gates.map(toGateView) : [];
  const prNumber = job.delivery?.prNumber;
  const runId = job.run?.runId;
  const showBranch =
    runId !== undefined && (state === "done" || state === "in-review" || feedbackReason !== undefined);
  const failureDetail = job.run?.stepEvents ? latestStepFailure(job.run.stepEvents) : undefined;
  return {
    jobId: job.jobId,
    title: job.title,
    repo: job.repo,
    workflow: job.workflow,
    state,
    dependsOn: dependencyViews(job, observation),
    stack: job.stack === true,
    ...(job.source ? { source: { kind: job.source.kind, ref: job.source.ref } } : {}),
    ...(runId ? { runId } : {}),
    ...(showBranch ? { branch: job.delivery?.branch ?? `yak/${runId}` } : {}),
    ...(job.deliver ? { deliver: job.deliver } : {}),
    ...(job.delivery?.prUrl ? { prUrl: job.delivery.prUrl } : {}),
    ...(prNumber ? { prNumber } : {}),
    ...(job.logPath ? { logPath: job.logPath } : {}),
    ...(job.specPath ? { specPath: job.specPath } : {}),
    ...(job.findingsPath ? { findingsPath: job.findingsPath } : {}),
    ...(job.reviewPostError ? { reviewPostError: job.reviewPostError } : {}),
    ...(job.reviewUrl ? { reviewUrl: job.reviewUrl } : {}),
    launchFailed: job.launchFailed,
    attemptCount: job.attemptCount ?? 0,
    maxAttempts: job.attemptCap ?? observation.maxAttempts,
    ...(job.lastFailureReason ? { lastFailureReason: job.lastFailureReason } : {}),
    ...(job.stopReason ? { stopReason: job.stopReason } : {}),
    ...(observation.holdDetail && (state === "queued" || state === "blocked" || state === "failed")
      ? { waitReason: observation.holdDetail }
      : {}),
    ...(job.nextRetryAt && !job.retriesExhausted ? { nextRetryAt: job.nextRetryAt } : {}),
    ...(job.ledgerError ? { ledgerError: job.ledgerError } : {}),
    ...(job.feedbackLedgerError ? { feedbackLedgerError: job.feedbackLedgerError } : {}),
    ...(feedbackReason ? { feedbackReason } : {}),
    ...(job.prConflict && (state === "in-review" || state === "running" || state === "needs-human")
      ? { prConflict: job.prConflict }
      : {}),
    ...(job.launchError ? { launchError: job.launchError } : {}),
    ...(state === "queued" && job.launchBlock ? { launchBlock: job.launchBlock } : {}),
    ...(job.delivery?.error ? { deliveryError: job.delivery.error } : {}),
    ...(job.delivery?.viewError ? { viewError: job.delivery.viewError } : {}),
    prPending: state === "in-review" && !prNumber,
    prClosedUnmerged: job.delivery?.prState === "CLOSED",
    noReadableApproval: state === "failed" && job.run?.status === "ok" && !job.run.gateDecision,
    ...(job.run && (job.run.status === "dead" || state === "dead")
      ? { cancelCommand: `fix: cd ${shellQuote(job.run.checkout)} && ${yakInvocation("cancel", job.run.runId)}` }
      : {}),
    gates,
    canApprove: gates.some((gate) => gate.choices.includes("approve")),
    canReject: gates.some((gate) => gate.choices.includes("reject")),
    canRevise: gates.some((gate) => gate.choices.includes("approve") || gate.choices.includes("revise")),
    steps: progressFor(job),
    ...(stallAt ? { stallActivityAt: stallAt } : {}),
    ...(job.createdAt ? { createdAt: job.createdAt } : {}),
    ...(job.run?.startedAt ? { startedAt: job.run.startedAt } : {}),
    ...(job.run?.finishedAt ? { finishedAt: job.run.finishedAt } : {}),
    ...(job.logTail ? { logTail: job.logTail } : {}),
    ...(job.diffSummary ? { diffSummary: job.diffSummary } : {}),
    ...activityStamp(job),
    ...stepUsageField(job),
    ...(failureDetail ? { failureDetail } : {}),
    ...(job.run?.sandboxError ? { sandboxError: job.run.sandboxError } : {}),
    ...(job.sandboxed ? { sandboxed: true } : {}),
    ...boardFields(job),
    ...dependentsField(job, observation),
  };
}

function boardFields(job: ObservedJob): {
  rounds?: BoardReviewRound[];
  files?: BoardFile[];
  feedbackRounds?: FeedbackRound[];
} {
  const runDir = job.run ? join(job.run.checkout, ".runs", job.run.runId) : undefined;
  const rounds = readReviewRounds(runDir);
  const files = readBoardFiles({
    ...(runDir ? { runDir } : {}),
    ...(job.specPath ? { specPath: job.specPath } : {}),
    ...(job.findingsPath ? { findingsPath: job.findingsPath } : {}),
    ...(job.workflow !== INVESTIGATION_WORKFLOW && job.diffSummary ? { diffSummary: job.diffSummary } : {}),
    ...(job.logTail ? { logTail: job.logTail } : {}),
    ...(job.workflow ? { workflow: job.workflow } : {}),
    gates: job.run?.gates ?? [],
  });
  for (const round of job.feedbackRounds ?? []) {
    const label = round.trigger === "ci" ? "CI" : "review";
    files.push({
      id: `feedback-r${round.round}`,
      group: "Feedback",
      label: `R${round.round} ${label}.md`,
      text: feedbackRoundText(round),
      tone: round.outcome ? "good" : "warn",
    });
  }
  return {
    ...(rounds.length > 0 ? { rounds } : {}),
    ...(job.feedbackRounds?.length ? { feedbackRounds: job.feedbackRounds } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}

/** Later of the run activity clock and the launch log clock, as ISO. */
function stallStamp(job: ObservedJob): string | undefined {
  const runAt = job.run?.activityMs;
  const launchAt = job.launchActivityMs;
  const ms = runAt === undefined ? launchAt : launchAt === undefined ? runAt : Math.max(runAt, launchAt);
  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

function activityStamp(job: ObservedJob): { lastActivityAt?: string; latestNote?: string; latestNoteAt?: string } {
  const run = job.run;
  if (!run || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(run.runId)) return {};
  const { at, note } = newestActivity(join(run.checkout, ".runs", run.runId));
  return { ...(at ? { lastActivityAt: at } : {}), ...(note ? { latestNote: note.text, latestNoteAt: note.at } : {}) };
}

function stepUsageField(job: ObservedJob): { stepUsage?: StepUsage[] } {
  const run = job.run;
  if (!run || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(run.runId)) return {};
  const usage = readStepUsage(join(run.checkout, ".runs", run.runId), progressFor(job));
  return usage.length > 0 ? { stepUsage: usage } : {};
}

function progressFor(job: ObservedJob): StepProgress[] {
  if (job.fixInProgress && !job.run) {
    return [
      { id: "build", phase: "current" },
      { id: "land", phase: "pending" },
    ];
  }
  const plan = job.run?.stepPlan?.length ? job.run.stepPlan : (job.stepPlan ?? []);
  return stepProgress(plan, job.run?.stepEvents ?? []);
}

function toGateView(gate: ObservedGate): StatusGateView {
  const choices = gate.choices?.length ? gate.choices : ["approve", "reject"];
  return {
    stepId: gate.stepId,
    prompt: gate.prompt,
    ...(gate.rendered ? { rendered: gate.rendered } : {}),
    choices,
    artifacts: gate.artifacts ?? [],
    reviews: gate.reviews ?? [],
  };
}

function dependencyViews(job: ObservedJob, observation: Observation): StatusDependency[] {
  const reasons = blockReasons(job, observation);
  return job.dependsOn.map((dep) => {
    const upstream = observation.jobs.find((candidate) => candidate.jobId === dep);
    const state: StatusDependency["state"] = !upstream ? "missing" : upstream.error ? "invalid" : jobState(upstream, observation);
    const blockedDetail = reasons.find((reason) => reason.dep === dep)?.detail;
    return {
      jobId: dep,
      state,
      ...(blockedDetail ? { blockedDetail } : {}),
    };
  });
}

function dependentsField(job: ObservedJob, observation: Observation): { dependents?: string[] } {
  const dependents = observation.jobs
    .filter((candidate) => !candidate.error && candidate.dependsOn.includes(job.jobId))
    .map((candidate) => candidate.jobId);
  return dependents.length > 0 ? { dependents } : {};
}

function blockReasons(job: ObservedJob, observation: Observation): { dep: string; detail: string }[] {
  const reasons: { dep: string; detail: string }[] = [];
  for (const dep of job.dependsOn) {
    const upstream = observation.jobs.find((candidate) => candidate.jobId === dep);
    if (!upstream) {
      reasons.push({ dep, detail: `blocked on missing job ${dep}` });
      continue;
    }
    if (upstream.cancelled) {
      reasons.push({ dep, detail: `blocked on cancelled job ${dep}` });
      continue;
    }
    if (job.stack) {
      if (!isLanded(upstream)) reasons.push({ dep, detail: `waiting for ${dep} to land` });
      continue;
    }
    if (isDone(upstream)) continue;
    const number = upstream.delivery?.prNumber;
    if (number && !upstream.delivery?.merged && upstream.delivery?.prState !== "CLOSED") {
      reasons.push({ dep, detail: `waiting for PR #${number} to merge` });
      continue;
    }
    if ((upstream.deliver ?? "local") === "pr" && isLanded(upstream)) {
      reasons.push({ dep, detail: `waiting for ${dep} to open a pull request` });
    }
  }
  return reasons;
}

export function renderTick(
  observation: Observation,
  actions: Action[],
  launches: LaunchReport[],
  delivers: DeliverReport[] = [],
  findings: FindingsReport[] = [],
  notes: ReliabilityNote[] = [],
  feedbackNotes: string[] = [],
): string {
  const lines = [`tick  inFlight=${inFlightCount(observation)}  maxConcurrent=${observation.maxConcurrent}`];
  for (const job of observation.jobs) {
    if (job.error) lines.push(`skip ${job.jobId} (invalid: ${job.error})`);
  }
  for (const action of actions) {
    if (action.type === "clear-breadcrumb") lines.push(`clear breadcrumb ${action.path}`);
  }
  for (const deliver of delivers) {
    lines.push(
      deliver.ok
        ? `deliver ${deliver.jobId}  ${deliver.repo}  ${deliver.detail}`
        : `deliver ${deliver.jobId}  ${deliver.repo}  failed: ${deliver.detail}`,
    );
  }
  for (const recorded of findings) {
    lines.push(
      recorded.status === "wrote"
        ? `findings ${recorded.jobId}  ${recorded.path}`
        : `findings ${recorded.jobId}  missing`,
    );
  }
  for (const note of notes) {
    const next = note.nextRetryAt ? `  next ${note.nextRetryAt}` : note.needsHuman ? "  needs human" : "";
    lines.push(`${note.kind} ${note.jobId}  ${note.reason}  attempt ${note.attempt}${next}`);
  }
  for (const note of feedbackNotes) {
    if (note.trim()) lines.push(note);
  }
  for (const launch of launches) {
    const verb = launch.blocked ? "blocked" : launch.kind === "fix" ? "fix" : launch.retry ? "retry" : "launch";
    lines.push(`${verb} ${launch.jobId}  ${launch.repo}`);
    for (const line of launch.output.split("\n")) {
      if (line.trim()) lines.push(`  ${line}`);
    }
  }
  const acted =
    actions.some(
      (action) =>
        action.type === "launch" ||
        action.type === "retry" ||
        action.type === "start-fix" ||
        action.type === "mark-feedback",
    ) ||
    launches.length > 0 ||
    delivers.length > 0 ||
    findings.length > 0;
  if (!acted) lines.push("nothing to launch");
  return `${lines.join("\n")}\n`;
}
