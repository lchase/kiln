import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { claudeCredentialPreflight } from "./auth.js";
import { buildAttention, type KilnStatus } from "./attention.js";
import { reviseSummary } from "./pr-summary.js";
import { answersReviews, attemptsFor, fixRoundsFor, reviewBotsFor, type LoadedKilnConfig } from "./config.js";
import {
  clearLaunchError,
  deliverJob,
  deliveryPath,
  launchErrorPath,
  plannedRemoteBranch,
  approverNotes,
  readDelivery,
  readLaunchError,
  resolveLaunchBase,
  writeDelivery,
  writeLaunchError,
  isMerged,
} from "./delivery.js";
import {
  applyThreadResults,
  conflictSource,
  conflictSummary,
  feedbackLedgerPath,
  feedbackSpec,
  KILN_MARKER,
  openFeedbackRound,
  parsePrSummary,
  parseThreadResults,
  planFeedback,
  openAsks,
  cleanReply,
  readFeedbackLedger,
  roundsExhausted,
  checkRunId,
  statusBody,
  threadReply,
  writeFeedbackLedger,
  type ExhaustReason,
  type FeedbackLedger,
  type FixTrigger,
  type PullRequestFeedback,
} from "./feedback.js";
import { readLatestArtifact } from "./step-result.js";
import {
  activeLaunchBlock,
  activeLaunchBlocks,
  appendEvent,
  queueControls,
  readEvents,
  type LaunchBlock,
  type LaunchFix,
} from "./events.js";
import { costFromJournal } from "./failure.js";
import { ensureFixTrailers } from "./fix-commit.js";
import { hostGitRefusal } from "./worktree-git.js";
import {
  holdDetail,
  pausedFrom,
  recordDailyCap,
  reviseNotesSinceRun,
  spendSnapshot,
  stopReasonFromEvents,
  withReviseNotes,
} from "./rails.js";
import {
  appendInvestigationFindings,
  existingFindingsPath,
  findingsFilePath,
  INVESTIGATION_WORKFLOW,
  readFindingsMarkdown,
  writeFindings,
} from "./findings.js";
import { defaultHost, type AgentStart, type KilnHost, type PullRequestState } from "./host.js";
import { jobFilePath, markJobCancelled, readJobSpec, resolveJobSpec } from "./jobs.js";
import { assertJobId, builtinSkillsDir, jobBasename, packageRoot } from "./paths.js";
import {
  canLaunch,
  decide,
  isLanded,
  jobState,
  launchOrder,
  type Observation,
  type ObservedArtifact,
  type ObservedGate,
  type ObservedJob,
  type ObservedRun,
  type RunStatus,
} from "./reconcile.js";
import {
  attemptLedgerPath,
  fileMtimeMs,
  isPidAlive,
  killTree,
  newestMtimeMs,
  readAttemptLedger,
  recoverRuns,
  resetAttemptLedger,
  type AttemptLedger,
  type ReliabilityNote,
} from "./reliability.js";
import { projectRunJournal, promptsHash } from "./project.js";
import { postApprovedReview, reviewPostForJob } from "./review-post.js";
import { ttlCached } from "./ttl-cache.js";
import {
  gateAnswerCommand,
  renderStatus,
  renderTick,
  statusView,
  yakCliPath,
  sandboxFailureDetail,
  type DeliverReport,
  type FindingsReport,
  type LaunchReport,
  type StepEvent,
} from "./report.js";
import {
  AGENT_SANDBOX_IMAGE,
  injectAgentSandbox,
  jobIsSandboxed,
  probeSandboxEnvironment,
  PROXY_SANDBOX_IMAGE,
  requiredMicrovmCheckpoints,
  requiredSandboxImages,
  MICROVM_CHECKPOINT,
  resolveSandbox,
  sandboxIsEnabled,
  sandboxPreflight,
  sandboxPreflightFor,
  type SandboxFacts,
} from "./sandbox.js";
import { JobSchema, type Job, type JobState } from "./schemas.js";
import { applyWorktrees, planWorktrees, renderCleanPlan } from "./worktrees.js";
import {
  ensureReviewHead,
  evaluateTriggers,
  recordOwnedPullRequest,
  reviewHeadOf,
} from "./triggers.js";
import {
  assertWorkflowName,
  installedYakLoadsSkillDirs,
  installedYakLoadsSkills,
  workflowNamesSkills,
  leafStepIds,
  materializeWorkflow,
  REVIEW_WORKFLOW,
  workflowInputs,
  workflowNeedsTestCommand,
  workflowStepPlan,
  type MaterializeOptions,
} from "./workflow.js";

interface JournalEvent {
  t: string;
  at?: string;
  tag?: string;
  status?: string;
  stepId?: string;
  pid?: number;
  reason?: string;
  failure?: { detail?: unknown; reason?: unknown };
}

interface Breadcrumb {
  path: string;
  jobId: string;
  pid: number;
  logPath: string;
}

interface World {
  observation: Observation;
  jobs: Map<string, Job>;
  /** Runs by job tag, scanned with this observation. A run that starts later is not in it. */
  runs: Map<string, ObservedRun[]>;
}

const TAG_PREFIX = "kiln:";

export function jobTag(jobId: string): string {
  return `${TAG_PREFIX}${jobId}`;
}

export function parseJobTag(tag: string): string | undefined {
  if (!tag.startsWith(TAG_PREFIX)) return undefined;
  const id = tag.slice(TAG_PREFIX.length);
  if (!id || id.includes("/")) return undefined;
  return id;
}

/** The derived view `kiln status` prints and `kiln serve` renders. */
export function readStatus(config: LoadedKilnConfig, jobId?: string, host: KilnHost = defaultHost()): KilnStatus {
  const view = statusView(observe(config, host).observation, jobId);
  return { ...view, attention: buildAttention(view.jobs) };
}

export interface TickOptions {
  /**
   * Process start (`kiln tick`, or `kiln serve` before it listens).
   * A run that still looks in progress but whose process is gone is `orphaned`.
   * Later ticks in the same serve process pass false so a crash stays `crashed`.
   * Default true.
   */
  startup?: boolean;
  /** Clock for stall detection and retry backoff. Defaults to the current time. */
  now?: Date;
  /**
   * First trigger pass in this process. A missed cron slot fires once.
   * Defaults to `startup`. `kiln serve` passes true only on its first tick.
   */
  triggerStartup?: boolean;
  /** Docker, image, yak, and credential facts. Tests pass this; tick probes otherwise. */
  sandboxFacts?: SandboxFacts;
}

export function runStatus(config: LoadedKilnConfig, jobId?: string, host: KilnHost = defaultHost()): string {
  return renderStatus(readStatus(config, jobId, host), { steps: jobId !== undefined });
}

export function runTick(
  config: LoadedKilnConfig,
  host: KilnHost = defaultHost(),
  options: TickOptions = {},
): string {
  const startup = options.startup ?? true;
  const now = options.now ?? new Date();
  return withTickLock(config.kilnDir, () => {
    const notes = recoverRuns(config, observe(config, host, now).observation.jobs, { startup, now });
    const facts = sandboxIsEnabled(config)
      ? (options.sandboxFacts ??
        probeSandboxEnvironment(process.env, requiredSandboxImages(config), requiredMicrovmCheckpoints(config)))
      : undefined;
    const midway = observe(config, host, now);
    bindOpenFixRuns(config, midway);
    const published = publishReadyFixes(config, host, midway);
    published.push(...answerReviewThreads(config, host, midway));
    published.push(...reviseDescriptions(config, host, midway));
    evaluateTriggers({
      config,
      now,
      startup: options.triggerStartup ?? startup,
      ...(host.reviews ? { reviews: host.reviews } : {}),
    });
    const world = observe(config, host, now);
    const feedbackNotes = watchPullRequests(config, world, host, now);
    feedbackNotes.push(...updateConflictingBranches(config, world, host));
    feedbackNotes.push(...rerunFlakyChecks(config, world, host));
    const actions = decide(world.observation, now);
    if (world.observation.spendBlocked) {
      recordDailyCap(config.kilnDir, spendSnapshot(readEvents(config.kilnDir, { warn: () => {} }), config.dailyDollarCap, now), now);
    }
    const applied = apply(config, world, actions, host, notes, now, [...published, ...feedbackNotes], facts);
    const cleaned = config.keepWorktrees
      ? []
      : applyWorktrees(config, planWorktrees(config, world.observation, world.runs));
    const body = `${applied}${cleaned.map((done) => `${done.outcome} ${done.entry.runId}\n`).join("")}`;
    const heads = [
      claudeCredentialPreflight(process.env, config.adapter),
      facts ? sandboxPreflight(config, facts) : undefined,
    ].filter((line): line is string => Boolean(line));
    return heads.length > 0 ? `${heads.join("\n")}\n${body}` : body;
  });
}

export interface CleanOptions {
  /** Remove what the plan lists as removable. Without it nothing changes. */
  apply?: boolean;
  /** Limit to one registered repo. */
  repo?: string;
}

/**
 * `kiln clean`: list every worktree under `.yak/worktrees/` with its owner and
 * what cleanup would do. `apply` removes the removable ones and ignores
 * `keepWorktrees`. Runs under the tick lock.
 */
export function cleanWorktrees(config: LoadedKilnConfig, options: CleanOptions = {}, host: KilnHost = defaultHost()): string {
  if (options.repo !== undefined && !config.repos[options.repo]) {
    throw new Error(`Repo ${options.repo} is not registered.`);
  }
  return withActionLock(config.kilnDir, () => {
    const world = observe(config, host);
    const entries = planWorktrees(config, world.observation, world.runs, options.repo);
    if (!options.apply) return renderCleanPlan(entries);
    const listed = renderCleanPlan(entries);
    const outcomes = applyWorktrees(config, entries);
    const tail = outcomes.map((done) => {
      const branch = done.branch ? `  branch ${done.branch}` : "";
      const snapshot = done.snapshot ? `  snapshot ${done.snapshot.slice(0, 12)}` : "";
      const detail = done.outcome === "kept" && done.detail ? `  ${done.detail}` : "";
      return `${done.outcome} ${done.entry.runId}${branch}${snapshot}${detail}\n`;
    });
    return `${listed}${tail.length > 0 ? tail.join("") : "cleaned 0\n"}`;
  });
}

/** Startup pass shared by `kiln tick` (via `runTick`) and `kiln serve`. Idempotent. */
export function startupRecovery(config: LoadedKilnConfig, host: KilnHost = defaultHost(), now = new Date()): void {
  try {
    withTickLock(config.kilnDir, () => {
      recoverRuns(config, observe(config, host, now).observation.jobs, { startup: true, now });
    });
  } catch (error) {
    // A tick that outlived the previous serve (dev restarts kill serve, not its tick child) holds the lock.
    // Skip, as documented on withTickLock: throwing here made serve exit before it ever listened.
    if (!/^Another kiln tick is running/.test(errorMessage(error))) throw error;
  }
}

export function answerJob(
  config: LoadedKilnConfig,
  jobId: string,
  choice: "approve" | "reject",
  host: KilnHost = defaultHost(),
): string {
  const world = observe(config, host);
  const job = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
  if (!job) {
    throw new Error(`No job ${jobId}.`);
  }
  if (job.error) {
    throw new Error(`Job ${jobId} is invalid: ${job.error}`);
  }
  const state = jobState(job, world.observation);
  if (state !== "needs-human" || !job.run) {
    throw new Error(`Job ${jobId} is ${state}, not needs-human.`);
  }
  const gate = gateForChoice(job.run.gates, choice);
  if (!gate) {
    throw new Error(`Job ${jobId} has no open gate that accepts ${choice}.`);
  }
  if (choice === "approve" && job.workflow === REVIEW_WORKFLOW) {
    postApprovedReview({
      kilnDir: config.kilnDir,
      jobId,
      runId: job.run.runId,
      repo: job.repo,
      sourceRef: job.source?.kind === "trigger" ? job.source.ref : undefined,
      checkout: job.run.checkout,
      host,
      paused: world.observation.paused === true,
      spendBlocked: world.observation.spendBlocked === true,
    });
  }
  const command = gateAnswerCommand(job.run.checkout, job.run.runId, gate, choice, job.run.title ?? job.title, {
    ...kilnStepEnv(config, jobId),
    KILN_RUN_ID: job.run.runId,
    KILN_CHECKOUT: job.run.checkout,
  });
  const result = spawnSync("sh", ["-c", command], { encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    throw new Error(output.trim() || `Could not ${choice} job ${jobId}.`);
  }
  const noted = gateEdit(job.run.checkout, job.run.runId, gate.stepId);
  appendEvent(config.kilnDir, {
    job_id: jobId,
    run_id: job.run.runId,
    event: "gate.resolved",
    step: gate.stepId,
    properties: {
      decision: choice,
      by: "human",
      repo: job.repo,
      ...noted,
      once: `gate.resolved:${gate.stepId}`,
    },
  });
  if (choice === "approve") {
    recordInvestigationFindings(config, observe(config, host), jobId);
  }
  return output.endsWith("\n") || output.length === 0 ? output : `${output}\n`;
}

/**
 * Run a failed or dead job again. The board Retry button and `kiln retry`
 * both call this.
 * A landed job whose only failure is opening the pull request is handed to
 * the same deliver path tick uses. Everything else is a new `yak run`, the
 * same launch tick uses. The attempt ledger is cleared either way, and the
 * current run id is ignored so a dead job is not stuck on the old journal.
 * A dead journal is cancelled first.
 */
export interface CancelQueuedOptions {
  repo?: string;
  workflow?: string;
  now?: Date;
}

/**
 * Cancel queued jobs that have not started.
 * A running, blocked, or finished job is left alone. Calling again is a no-op.
 * The event log records `job.cancelled`. Branches are not deleted.
 */
export function cancelQueuedJobs(
  config: LoadedKilnConfig,
  options: CancelQueuedOptions = {},
  host: KilnHost = defaultHost(),
): { cancelled: string[] } {
  return withActionLock(config.kilnDir, () => {
    if (options.repo && !config.repos[options.repo]) {
      throw new Error(`Unknown repo ${options.repo}.`);
    }
    if (options.workflow) assertWorkflowName(options.workflow, config.overlay.workflowsDir);
    const now = options.now ?? new Date();
    const world = observe(config, host, now);
    const cancelled: string[] = [];
    for (const observed of world.observation.jobs) {
      if (observed.error) continue;
      if (options.repo && observed.repo !== options.repo) continue;
      if (options.workflow && observed.workflow !== options.workflow) continue;
      if (jobState(observed, world.observation) !== "queued") continue;
      const job = world.jobs.get(observed.jobId);
      if (!job || job.cancelledAt) continue;
      markJobCancelled(config, job, now);
      appendEvent(config.kilnDir, {
        job_id: job.id,
        event: "job.cancelled",
        ts: now.toISOString(),
        properties: {
          repo: job.repo,
          workflow: job.workflow,
          once: "job.cancelled",
        },
      });
      cancelled.push(job.id);
    }
    return { cancelled };
  });
}

export interface CancelJobResult {
  outcome: "cancelled" | "already-cancelled" | "finished";
  /** Derived state before this cancel. Omitted when the job was already cancelled. */
  was?: JobState;
  message: string;
}

/**
 * Stop one job, whatever it is doing. `kiln cancel <jobId>` and the board
 * Stop button both call this. The job file is stamped first, so a crash
 * mid-stop cannot relaunch it, and one `job.cancelled` records the prior
 * state. A live launch or run process tree is killed and `yak cancel`
 * closes the journal. No gate is answered, nothing is posted or delivered,
 * and branches, worktrees, and pull requests are left as they are.
 * Done and rejected jobs are left alone. A second call writes nothing; it
 * only finishes stopping a process an earlier call could not kill.
 */
export function cancelJob(
  config: LoadedKilnConfig,
  jobId: string,
  host: KilnHost = defaultHost(),
  now = new Date(),
): CancelJobResult {
  assertJobId(jobId);
  return withActionLock(config.kilnDir, () => {
    const world = observe(config, host, now);
    const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
    if (!observed) throw new Error(`No job ${jobId}.`);
    const job = world.jobs.get(jobId);
    if (!job) throw new Error(`Job ${jobId} is invalid: ${observed.error ?? "unreadable job file"}`);
    if (job.cancelledAt) {
      const stopped = stopJobProcesses(config, observed);
      const note = stopped.length > 0 ? `; stopped process ${stopped.join(", ")}` : "";
      return { outcome: "already-cancelled", message: `${jobId} already cancelled${note}` };
    }
    const was = jobState(observed, world.observation);
    if (was === "done" || was === "rejected") {
      return { outcome: "finished", was, message: `${jobId} is ${was}; nothing to stop` };
    }
    markJobCancelled(config, job, now);
    appendEvent(config.kilnDir, {
      job_id: job.id,
      ...(observed.run ? { run_id: observed.run.runId } : {}),
      event: "job.cancelled",
      ts: now.toISOString(),
      properties: { repo: job.repo, workflow: job.workflow, was, once: "job.cancelled" },
    });
    stopJobProcesses(config, observed);
    return { outcome: "cancelled", was, message: `cancelled ${jobId} (was ${was})` };
  });
}

export interface QueueActionResult {
  changed: boolean;
  message: string;
}

/**
 * Move a job that has not started to the front of the queue. `kiln next` and
 * the board Run next button both call this. The most recent move goes first.
 * A blocked job keeps its place and launches once its dependencies are met.
 */
export function prioritizeJob(
  config: LoadedKilnConfig,
  jobId: string,
  host: KilnHost = defaultHost(),
  now = new Date(),
): QueueActionResult {
  return queueAction(config, jobId, "next", host, now);
}

/** Keep a job that has not started from launching or retrying until `releaseJob`. It takes no slot. */
export function holdJob(
  config: LoadedKilnConfig,
  jobId: string,
  host: KilnHost = defaultHost(),
  now = new Date(),
): QueueActionResult {
  return queueAction(config, jobId, "hold", host, now);
}

/** End a hold. The job goes back to where its other ordering puts it. */
export function releaseJob(
  config: LoadedKilnConfig,
  jobId: string,
  host: KilnHost = defaultHost(),
  now = new Date(),
): QueueActionResult {
  return queueAction(config, jobId, "release", host, now);
}

const QUEUE_EVENT = { next: "job.prioritized", hold: "job.held", release: "job.released" } as const;

/**
 * Order and holds are events, never job-file fields. Only a job `launchOrder`
 * lists can be moved, held, or released. A repeat writes nothing.
 */
function queueAction(
  config: LoadedKilnConfig,
  jobId: string,
  action: keyof typeof QUEUE_EVENT,
  host: KilnHost,
  now: Date,
): QueueActionResult {
  assertJobId(jobId);
  return withActionLock(config.kilnDir, () => {
    const world = observe(config, host, now);
    const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
    if (!observed) throw new Error(`No job ${jobId}.`);
    const job = world.jobs.get(jobId);
    if (!job) throw new Error(`Job ${jobId} is invalid: ${observed.error ?? "unreadable job file"}`);
    const was = jobState(observed, world.observation);
    const order = launchOrder(world.observation, now);
    if (!order.some((entry) => entry.job.jobId === jobId)) {
      return { changed: false, message: `kiln: ${jobId} is ${was}; ${action} only applies to jobs that have not started` };
    }
    if (action === "hold" && observed.held) return { changed: false, message: `kiln: ${jobId} already held` };
    if (action === "release" && !observed.held) return { changed: false, message: `kiln: ${jobId} is not held` };
    if (action === "next") {
      const newest = Math.max(-1, ...order.map((entry) => entry.job.prioritizedIndex ?? -1));
      if (observed.prioritizedIndex === newest) return { changed: false, message: `kiln: ${jobId} already first` };
    }
    appendEvent(config.kilnDir, {
      job_id: jobId,
      event: QUEUE_EVENT[action],
      ts: now.toISOString(),
      properties: { repo: job.repo, was },
    });
    const stillHeld = observed.held ? " (still held; release it to launch)" : "";
    const done = { next: `moved ${jobId} to the front${stillHeld}`, hold: `held ${jobId}`, release: `released ${jobId}` };
    return { changed: true, message: done[action] };
  });
}

/** `kiln queue`: every job that has not started, in launch order. */
export function renderQueue(config: LoadedKilnConfig, host: KilnHost = defaultHost(), now = new Date()): string {
  const entries = launchOrder(observe(config, host, now).observation, now);
  if (entries.length === 0) return "queue empty\n";
  return `${entries
    .map((entry, index) => `${index + 1}  ${entry.job.jobId}  ${entry.job.repo}  ${entry.job.title}  ${entry.reason}`)
    .join("\n")}\n`;
}

/** Live launch and run pids of a job. A finished run's pid is never returned. */
function liveJobPids(config: LoadedKilnConfig, observed: ObservedJob): number[] {
  const crumb = readBreadcrumbs(config.kilnDir).find((candidate) => candidate.jobId === observed.jobId);
  const run = observed.run;
  const pids = [crumb?.pid, run?.status === "alive" ? run.pid : undefined];
  return pids.filter((pid): pid is number => pid !== undefined && pidAlive(pid));
}

/**
 * Kill the launch and run process trees that are still alive, close an
 * unfinished yak journal, and drop the launch breadcrumb. A finished run
 * is not touched, so a recycled pid of an old run is never signalled.
 * Returns the pids it killed.
 */
function stopJobProcesses(config: LoadedKilnConfig, observed: ObservedJob): number[] {
  const run = observed.run;
  const pids = liveJobPids(config, observed);
  for (const pid of pids) {
    if (!killTree(pid)) {
      throw new Error(`Could not stop process ${pid} for job ${observed.jobId}. Run kiln cancel ${observed.jobId} again.`);
    }
  }
  if (run && (run.status === "alive" || run.status === "suspended" || run.status === "dead")) {
    try {
      spawnSync(process.execPath, [yakCliPath(), "cancel", run.runId], {
        cwd: run.checkout,
        encoding: "utf8",
        timeout: 20_000,
      });
    } catch {
      // Best effort, as in retry. The job file already says cancelled.
    }
  }
  rmSync(breadcrumbPath(config.kilnDir, observed.jobId), { force: true });
  return pids;
}

const ACTIVE_STATES: readonly JobState[] = ["running", "approved", "needs-human", "in-review"];

/**
 * Delete Kiln's own records for one job that is no longer active. The CLI
 * and the board Remove button both call this. Git is not touched: the
 * branch, worktree, and pull request stay. The event log keeps the job's
 * history and gains one `job.removed`. A spec outside the kiln home is
 * never deleted.
 */
export function removeJob(
  config: LoadedKilnConfig,
  jobId: string,
  host: KilnHost = defaultHost(),
): { branch?: string; removed: string[] } {
  assertJobId(jobId);
  return withActionLock(config.kilnDir, () => {
    const world = observe(config, host);
    const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
    if (!observed) throw new Error(`No job ${jobId}.`);
    const state = jobState(observed, world.observation);
    if (!observed.error && ACTIVE_STATES.includes(state)) {
      throw new Error(`Job ${jobId} is ${state}. Run kiln cancel ${jobId} first.`);
    }
    if (liveJobPids(config, observed).length > 0) {
      throw new Error(`Job ${jobId} still has a live process. Run kiln cancel ${jobId} first.`);
    }
    const dependents = world.observation.jobs
      .filter((candidate) => !candidate.error && candidate.dependsOn.includes(jobId))
      .map((candidate) => candidate.jobId);
    if (dependents.length > 0) {
      throw new Error(`Job ${jobId} is needed by ${dependents.join(", ")}. Remove or cancel those first.`);
    }
    const job = world.jobs.get(jobId);
    const kilnDir = config.kilnDir;
    const base = jobBasename(jobId);
    const paths = [
      jobFilePath(config.jobsDir, jobId),
      join(kilnDir, "rendered", base),
      attemptLedgerPath(kilnDir, jobId),
      feedbackLedgerPath(kilnDir, jobId),
      deliveryPath(kilnDir, jobId),
      launchErrorPath(kilnDir, jobId),
      breadcrumbPath(kilnDir, jobId),
      join(kilnDir, "logs", `${base}.log`),
    ];
    // Only Kiln's own spec copy, never another record a hand-edited job file names.
    const ownSpec = resolve(kilnDir, "specs", `${jobId}.md`);
    if (job && !isAbsolute(job.spec) && resolve(kilnDir, job.spec) === ownSpec) paths.push(ownSpec);
    const removed = paths.filter((path) => existsSync(path));
    for (const path of removed) rmSync(path, { recursive: true, force: true });
    const branch = observed.run ? `yak/${observed.run.runId}` : undefined;
    appendEvent(kilnDir, {
      job_id: jobId,
      event: "job.removed",
      properties: {
        repo: job?.repo || observed.repo || "unknown",
        workflow: job?.workflow || observed.workflow || "unknown",
        ...(branch ? { branch } : {}),
        once: "job.removed",
      },
    });
    return { ...(branch ? { branch } : {}), removed };
  });
}

export function retryJob(config: LoadedKilnConfig, jobId: string, host: KilnHost = defaultHost()): string {
  return withActionLock(config.kilnDir, () => {
    const world = observe(config, host);
    const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
    if (!observed) throw new Error(`No job ${jobId}.`);
    if (observed.error) throw new Error(`Job ${jobId} is invalid: ${observed.error}`);
    const state = jobState(observed, world.observation);
    if (!canManualRetry(state, observed)) {
      throw new Error(`Job ${jobId} is ${state}, not failed, dead, or stopped for a person.`);
    }
    const job = world.jobs.get(jobId);
    if (!job) throw new Error(`No job ${jobId}.`);
    const crumb = readBreadcrumbs(config.kilnDir).find((candidate) => candidate.jobId === jobId);
    if (crumb && pidAlive(crumb.pid)) {
      throw new Error(`Job ${jobId} is already launching.`);
    }
    appendEvent(config.kilnDir, {
      job_id: jobId,
      event: "job.retried",
      properties: { by: "human", repo: job.repo },
    });
    if (isConflictStop(state, observed)) {
      // The pull request is still there. Clear the stop and let the next tick read it again.
      const ledger = readFeedbackLedger(config.kilnDir, jobId);
      if (ledger && ledger !== "corrupt") {
        ledger.retryFrom = ledger.rounds.length;
        delete ledger.exhausted;
        delete ledger.conflict;
        writeFeedbackLedger(config.kilnDir, ledger);
      }
      return `retry ${jobId}  ${job.repo}\ncleared the conflict stop, the next tick reads the pull request again\n`;
    }
    const cleared = observed.attemptCount ?? 0;
    resetAttemptLedger(config.kilnDir, jobId, observed.run?.runId);
    rmSync(breadcrumbPath(config.kilnDir, jobId), { force: true });
    clearLaunchError(config.kilnDir, jobId);
    const noun = cleared === 1 ? "attempt" : "attempts";
    const clearedLine = `cleared ${cleared} ${noun}\n`;
    if (shouldRedeliver(observed)) {
      const report = deliverObserved(config, world, jobId, host);
      if (!report.ok) throw new Error(report.detail);
      const detail = report.detail.endsWith("\n") || report.detail.length === 0 ? report.detail : `${report.detail}\n`;
      return `retry ${jobId}  ${job.repo}\n${clearedLine}${detail}`;
    }
    if ((state === "dead" || observed.stopReason) && observed.run) {
      try {
        spawnSync(process.execPath, [yakCliPath(), "cancel", observed.run.runId], {
          cwd: observed.run.checkout,
          encoding: "utf8",
          timeout: 20_000,
        });
      } catch {
        // Cancel is the same cleanup status prints. The new run still supersedes the journal.
      }
    }
    const logPath = join(config.kilnDir, "logs", `${jobBasename(job.id)}.log`);
    if (existsSync(logPath)) writeFileSync(logPath, "");
    const report = launchJob(config, world, job, host);
    const output = report.output.endsWith("\n") || report.output.length === 0 ? report.output : `${report.output}\n`;
    return `retry ${report.jobId}  ${report.repo}\n${clearedLine}${output}`;
  });
}

function canManualRetry(state: string, job: ObservedJob): boolean {
  if (state === "failed" || state === "dead") return true;
  if (isConflictStop(state, job)) return true;
  return state === "needs-human" && Boolean(job.stopReason) && (job.run?.gates.length ?? 0) === 0;
}

/** Needs-human because conflict rounds ran out while the pull request is open. */
function isConflictStop(state: string, job: ObservedJob): boolean {
  return state === "needs-human" && job.feedbackExhausted === true && job.prConflict !== undefined;
}

export const THREAD_ACTIONS = ["fix", "decline", "later"] as const;
export type ThreadAction = (typeof THREAD_ACTIONS)[number];

/** A refusal the Inbox shows as is. `status` is the HTTP code the server answers with. */
export class ThreadActionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * What the operator decided about one review thread Kiln left for them. `fix` replies in the thread as the
 * operator, which opens the next fix round on the next tick. `decline` and `later` reply and resolve the thread,
 * and no agent runs. The thread must be one the ledger shows waiting, so a request cannot name any other thread.
 */
export function answerThread(
  config: LoadedKilnConfig,
  jobId: string,
  input: { threadId: string; action: ThreadAction; note: string },
  host: KilnHost = defaultHost(),
): void {
  const note = cleanReply(input.note, 2_000);
  return withActionLock(config.kilnDir, () => {
    const ledger = readFeedbackLedger(config.kilnDir, jobId);
    if (!ledger || ledger === "corrupt") throw new ThreadActionError(`No review threads recorded for ${jobId}.`, 404);
    if (!openAsks(ledger.rounds).some((ask) => ask.threadId === input.threadId)) {
      throw new ThreadActionError("That thread is not waiting on you.", 409);
    }
    const job = observe(config, host).jobs.get(jobId);
    const prNumber = readDelivery(config.kilnDir, jobId)?.prNumber;
    const checkout = job ? config.repos[job.repo]?.path : undefined;
    const github = host.github;
    if (!job || !prNumber || !checkout || !github.replyToThread || !github.resolveThread) {
      throw new ThreadActionError("Kiln cannot reach this pull request.", 409);
    }
    const reply = {
      fix: note || "Please make this change.",
      decline: `${KILN_MARKER}reply -->\nNot changing this${note ? `: ${note}` : "."}`,
      later: `${KILN_MARKER}reply -->\nOut of scope for this pull request${note ? `: ${note}` : "."} It will be handled as a follow-up.`,
    }[input.action];
    try {
      github.replyToThread({ checkout, threadId: input.threadId, body: reply });
    } catch (error) {
      throw new ThreadActionError(`GitHub refused the reply: ${errorMessage(error)}`, 502);
    }
    for (const round of ledger.rounds) {
      for (const item of round.items) if (item.threadId === input.threadId) item.settled = input.action;
    }
    writeFeedbackLedger(config.kilnDir, ledger);
    if (input.action === "fix") return;
    try {
      github.resolveThread({ checkout, threadId: input.threadId });
    } catch (error) {
      throw new ThreadActionError(`Replied, but GitHub would not resolve the thread: ${errorMessage(error)}`, 502);
    }
  });
}

/**
 * Send a gated job back for another round. The note is stored on a
 * `gate.resolved` event (redacted, otherwise verbatim) and appended to the
 * spec the next launch passes into the prompt.
 */
export function reviseJob(
  config: LoadedKilnConfig,
  jobId: string,
  note: string,
  host: KilnHost = defaultHost(),
): string {
  const trimmed = note.trim();
  if (!trimmed) throw new Error("A revise note is required.");
  if (trimmed.length > 8_000) throw new Error("A revise note must be 8000 characters or fewer.");
  return withActionLock(config.kilnDir, () => {
    const world = observe(config, host);
    const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
    if (!observed) throw new Error(`No job ${jobId}.`);
    if (observed.error) throw new Error(`Job ${jobId} is invalid: ${observed.error}`);
    const state = jobState(observed, world.observation);
    const gate = observed.run?.gates[0];
    if (state !== "needs-human" || !observed.run || !gate) {
      throw new Error(`Job ${jobId} is ${state}, not waiting on a gate.`);
    }
    const job = world.jobs.get(jobId);
    if (!job) throw new Error(`No job ${jobId}.`);
    appendEvent(config.kilnDir, {
      job_id: jobId,
      run_id: observed.run.runId,
      event: "gate.resolved",
      step: gate.stepId,
      properties: {
        decision: "revise",
        by: "human",
        repo: job.repo,
        note: trimmed,
      },
    });
    resetAttemptLedger(config.kilnDir, jobId, observed.run.runId);
    rmSync(breadcrumbPath(config.kilnDir, jobId), { force: true });
    clearLaunchError(config.kilnDir, jobId);
    const events = readEvents(config.kilnDir, { warn: () => {} });
    const spend = spendSnapshot(events, config.dailyDollarCap);
    const paused = pausedFrom(events);
    const hold = holdDetail(paused, spend);
    if (hold) return `revised ${jobId}\n${hold}\n`;
    const again = observe(config, host);
    const report = launchJob(config, again, job, host);
    const output = report.output.endsWith("\n") || report.output.length === 0 ? report.output : `${report.output}\n`;
    return `revised ${jobId}  ${report.repo}\n${output}`;
  });
}

function shouldRedeliver(job: ObservedJob): boolean {
  if (!isLanded(job)) return false;
  if (job.delivery?.prState === "CLOSED") return false;
  return Boolean(job.delivery?.error) && !job.delivery?.prNumber;
}

function gateForChoice(gates: ObservedGate[], choice: "approve" | "reject"): ObservedGate | undefined {
  return (
    gates.find((gate) => gate.choices?.includes(choice)) ??
    gates.find((gate) => !gate.choices?.length)
  );
}

function observe(config: LoadedKilnConfig, host: KilnHost, now = new Date()): World {
  const loaded = loadJobs(config);
  const runs = scanRuns(config);
  const events = readEvents(config.kilnDir, { warn: () => {} });
  const paused = pausedFrom(events);
  const spend = spendSnapshot(events, config.dailyDollarCap, now);
  const waiting = holdDetail(paused, spend);
  const breadcrumbs = readBreadcrumbs(config.kilnDir);
  const jobs: ObservedJob[] = [];
  const records = new Map<string, Job>();
  const breadcrumbsToClear: Observation["breadcrumbsToClear"] = [];

  const ordered = [...loaded].sort((left, right) => {
    const byTime = (left.job?.createdAt ?? "").localeCompare(right.job?.createdAt ?? "");
    if (byTime !== 0) return byTime;
    return left.meta.jobId.localeCompare(right.meta.jobId);
  });

  for (const entry of ordered) {
    if (entry.job) records.set(entry.job.id, entry.job);
    const tag = jobTag(entry.meta.jobId);
    const ledgerResult = readAttemptLedger(config.kilnDir, entry.meta.jobId);
    const ledger = ledgerResult && ledgerResult !== "corrupt" ? ledgerResult : undefined;
    const feedbackResult = readFeedbackLedger(config.kilnDir, entry.meta.jobId);
    const feedback = feedbackResult && feedbackResult !== "corrupt" ? feedbackResult : undefined;
    const repoKnown = entry.job ? Boolean(config.repos[entry.job.repo]) : false;
    const repo = entry.job ? config.repos[entry.job.repo] : undefined;
    const deliver = repo?.deliver ?? "local";
    const deliveryRecord =
      entry.job && repo && deliver === "pr" ? readDelivery(config.kilnDir, entry.job.id) : undefined;
    const picked = selectJobRun(runs.get(tag) ?? [], ledger, feedback, deliveryRecord?.runId);
    const run = picked.run;
    const crumb = breadcrumbs.find((candidate) => candidate.jobId === entry.meta.jobId);
    if (crumb && run && !picked.retired) breadcrumbsToClear.push({ path: crumb.path });
    const childAlive = crumb ? pidAlive(crumb.pid) : false;
    const hideBase = picked.fixInProgress && !run;
    const launching = Boolean(crumb) && childAlive && (hideBase || !run || picked.retired);
    const launchFailed = Boolean(crumb) && !childAlive && (hideBase || !run || picked.retired);
    const repoError =
      entry.job && !repoKnown ? `Repo ${entry.job.repo} is not registered.` : undefined;
    const deliveryRunId = picked.fixInProgress ? deliveryRecord?.runId : run?.runId;
    const delivery =
      entry.job && repo && deliver === "pr"
        ? observedDelivery(config.kilnDir, host, repo.path, entry.job.id, deliveryRunId, !entry.job.cancelledAt)
        : undefined;
    const launchError = entry.job && !run ? readLaunchError(config.kilnDir, entry.job.id) : undefined;
    const stackError =
      entry.job?.stack && (entry.job.dependsOn?.length ?? 0) !== 1
        ? "stack needs exactly one dependency."
        : undefined;
    const logPath = crumb?.logPath || existingLog(config.kilnDir, entry.meta.jobId);
    if (run && logPath) run.activityMs = later(run.activityMs, fileMtimeMs(logPath));
    const launchActivityMs = later(crumb ? fileMtimeMs(crumb.path) : undefined, logPath ? fileMtimeMs(logPath) : undefined);
    const attemptCount = ledger?.attempts.length ?? 0;
    const lastFailure = ledger?.attempts.at(-1);
    const attemptCap = attemptsFor(config, entry.job?.repo ?? "");
    const exhausted =
      attemptCount >= attemptCap &&
      attemptCount > 0 &&
      !launching &&
      (picked.retired || !run || run.status === "dead" || run.status === "failed");
    const eventStop = entry.job ? stopReasonFromEvents(events, entry.job.id) : undefined;
    const stopReason = eventStop ?? (exhausted ? "attempt-cap" : undefined);
    const specPath = entry.job ? resolveJobSpec(config.kilnDir, entry.job.spec) : undefined;
    const findingsPath =
      entry.job?.workflow === INVESTIGATION_WORKFLOW
        ? existingFindingsPath(config.kilnDir, entry.job.id)
        : undefined;
    const reviewPost = entry.job
      ? reviewPostForJob(events, { jobId: entry.job.id, repo: entry.job.repo, source: entry.job.source })
      : {};
    const logTail = readLogTail(logPath);
    const stepPlan = entry.job ? workflowStepPlan(entry.job.workflow, config.overlay.workflowsDir) : undefined;
    const diffSummary =
      run &&
      run.status === "suspended" &&
      entry.job?.workflow !== INVESTIGATION_WORKFLOW
        ? ttlCached(diffSummaries, `${run.checkout}\0${run.runId}`, DIFF_SUMMARY_TTL_MS, Date.now(), () => readDiffSummary(config, run.checkout, run.runId))
        : undefined;
    jobs.push({
      jobId: entry.meta.jobId,
      repo: entry.job?.repo ?? "",
      workflow: entry.job?.workflow ?? "",
      title: entry.job?.title ?? "",
      dependsOn: entry.job?.dependsOn ?? [],
      ...(entry.job?.source ? { source: entry.job.source } : {}),
      ...(specPath ? { specPath } : {}),
      deliver,
      ...(entry.job?.stack ? { stack: true } : {}),
      ...(delivery ? { delivery } : {}),
      ...(findingsPath ? { findingsPath } : {}),
      ...(reviewPost.error ? { reviewPostError: reviewPost.error } : {}),
      ...(reviewPost.url ? { reviewUrl: reviewPost.url } : {}),
      launching,
      launchFailed,
      ...(launchError ? { launchError } : {}),
      ...(entry.job ? launchBlockField(events, entry.job.id) : {}),
      ...(entry.job ? queueFields(events, entry.job.id) : {}),
      ...(crumb ? { launchPid: crumb.pid } : {}),
      ...(launchActivityMs !== undefined ? { launchActivityMs } : {}),
      ...(logPath ? { logPath } : {}),
      ...(entry.job?.createdAt ? { createdAt: entry.job.createdAt } : {}),
      ...(entry.job?.cancelledAt ? { cancelled: true } : {}),
      ...(logTail ? { logTail } : {}),
      ...(diffSummary ? { diffSummary } : {}),
      ...(stepPlan && stepPlan.length > 0 ? { stepPlan } : {}),
      ...(run ? { run } : {}),
      attemptCount,
      ...(lastFailure ? { lastFailureReason: lastFailure.reason } : {}),
      ...(ledger?.nextRetryAt && !exhausted ? { nextRetryAt: ledger.nextRetryAt } : {}),
      ...(exhausted ? { retriesExhausted: true } : {}),
      ...(stopReason ? { stopReason } : {}),
      attemptCap,
      ...(picked.retired ? { runRetired: true } : {}),
      ...(ledgerResult === "corrupt" ? { ledgerError: "attempt ledger is unreadable" } : {}),
      ...(entry.job ? { sandboxed: jobIsSandboxed(config, entry.job.id, entry.job.workflow) } : {}),
      ...(feedback?.rounds.length ? { feedbackRounds: feedback.rounds } : {}),
      ...(feedback?.exhausted ? { feedbackExhausted: true } : {}),
      ...(feedback?.conflict ? { prConflict: { base: feedback.conflict.base, files: feedback.conflict.files } } : {}),
      ...(feedback?.ambiguous ? { feedbackAmbiguous: true } : {}),
      ...(feedbackResult === "corrupt" ? { feedbackLedgerError: "feedback ledger is unreadable" } : {}),
      ...(picked.fixInProgress ? { fixInProgress: true } : {}),
      ...(picked.fixAwaitingPublish ? { fixAwaitingPublish: true } : {}),
      ...(entry.meta.error || repoError || stackError
        ? { error: entry.meta.error ?? repoError ?? stackError }
        : {}),
    });
  }

  return {
    observation: {
      maxConcurrent: config.maxConcurrent,
      maxAttempts: config.maxAttempts,
      jobs,
      breadcrumbsToClear,
      ...(paused ? { paused: true } : {}),
      ...(spend.blocked ? { spendBlocked: true } : {}),
      ...(waiting ? { holdDetail: waiting } : {}),
    },
    jobs: records,
    runs,
  };
}

function apply(
  config: LoadedKilnConfig,
  world: World,
  actions: ReturnType<typeof decide>,
  host: KilnHost,
  notes: ReliabilityNote[] = [],
  now = new Date(),
  feedbackNotes: string[] = [],
  sandboxFacts?: SandboxFacts,
): string {
  const launches: LaunchReport[] = [];
  const delivers: DeliverReport[] = [];
  const findings: FindingsReport[] = [];
  for (const action of actions) {
    if (action.type === "clear-breadcrumb") {
      rmSync(action.path, { force: true });
      continue;
    }
    if (action.type === "deliver") {
      delivers.push(deliverObserved(config, world, action.jobId, host));
      continue;
    }
    if (action.type === "record-findings") {
      const recorded = recordInvestigationFindings(config, world, action.jobId);
      if (recorded.status !== "skip") findings.push(recorded);
      continue;
    }
    if (action.type === "mark-feedback") {
      markFeedback(config.kilnDir, action.jobId, action.reason);
      feedbackNotes.push(`${action.reason} ${action.jobId}`);
      continue;
    }
    if (action.type === "start-fix") {
      const job = world.jobs.get(action.jobId);
      if (!job) {
        throw new Error(`Tick planned a fix for ${action.jobId}, which is not in the observed jobs.`);
      }
      const blocked = sandboxBlock(config, "fix", sandboxFacts);
      if (blocked) {
        feedbackNotes.push(`fix ${action.jobId} not started\n${blocked}`);
        continue;
      }
      const report = startFix(config, world, job, host, now, sandboxFacts);
      launches.push({ ...report, kind: "fix" });
      continue;
    }
    const job = world.jobs.get(action.jobId);
    if (!job) {
      throw new Error(`Tick planned a launch for ${action.jobId}, which is not in the observed jobs.`);
    }
    // A config block is not a launch. Keep walking the ready queue so one
    // missing test command does not hold the only slot for the tick.
    const retry = action.type === "retry";
    let opened = false;
    for (const queued of launchQueue(world, job, now)) {
      if (opened) break;
      const report = launchJob(config, world, queued, host, sandboxFacts);
      launches.push(retry && queued.id === job.id ? { ...report, retry: true } : report);
      if (!report.blocked) opened = true;
    }
  }
  return renderTick(world.observation, actions, launches, delivers, findings, notes, feedbackNotes);
}

/**
 * Copy an approved investigation's markdown into `<kilnDir>/findings`.
 * A file that is already present is left as it is. A missing or incomplete
 * artifact is reported and does not fail the tick.
 */
function recordInvestigationFindings(
  config: LoadedKilnConfig,
  world: World,
  jobId: string,
): FindingsReport | { status: "skip"; jobId: string } {
  const job = world.jobs.get(jobId);
  const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
  if (!job || job.workflow !== INVESTIGATION_WORKFLOW || !observed?.run || !isLanded(observed)) {
    return { status: "skip", jobId };
  }
  if (observed.findingsPath) return { status: "skip", jobId };
  const markdown = readFindingsMarkdown(observed.run.checkout, observed.run.runId);
  if (!markdown) return { status: "missing", jobId };
  const path = writeFindings(config.kilnDir, job.id, markdown);
  return { status: "wrote", jobId, path };
}

function deliverObserved(
  config: LoadedKilnConfig,
  world: World,
  jobId: string,
  host: KilnHost,
): DeliverReport {
  const job = world.jobs.get(jobId);
  const observed = world.observation.jobs.find((candidate) => candidate.jobId === jobId);
  const repo = job ? config.repos[job.repo] : undefined;
  if (!job || !observed?.run || !repo) {
    const detail = `Job ${jobId} is not ready to open a pull request.`;
    return { jobId, repo: job?.repo ?? "", ok: false, detail };
  }
  try {
    const baseBranch = pullRequestBase(world, job, repo, host);
    const outcome = deliverJob({
      config,
      job,
      checkout: repo.path,
      runId: observed.run.runId,
      baseBranch,
      host,
    });
    return { jobId, repo: job.repo, ok: outcome.ok, detail: outcome.detail };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeDelivery(config.kilnDir, {
      jobId,
      runId: observed.run.runId,
      branch: plannedRemoteBranch(job, repo.branchTemplate),
      base: repo.base ?? "unknown",
      pushed: false,
      error: message,
    });
    return { jobId, repo: job.repo, ok: false, detail: message };
  }
}

/** Stacked jobs target the upstream branch. Everyone else targets the repo base. */
function pullRequestBase(
  world: World,
  job: Job,
  repo: { path: string; base?: string },
  host: KilnHost,
): string {
  if (job.stack) {
    const branch = upstreamBranch(world, job);
    if (!branch) {
      throw new Error(`Job ${job.id} is stacked but its upstream has no branch to target.`);
    }
    return branch;
  }
  if (repo.base) return repo.base;
  host.git.fetch(repo.path);
  return host.git.defaultBranch(repo.path);
}

function assertStackTarget(world: World, job: Job): void {
  if (!job.stack) return;
  const upstreamId = job.dependsOn?.[0];
  if (!upstreamId) return;
  const upstream = world.jobs.get(upstreamId);
  if (upstream?.workflow !== INVESTIGATION_WORKFLOW) return;
  throw new Error(
    `stack cannot target investigation job ${upstream.id}. An investigation does not land a branch.`,
  );
}

/** Spec text for this launch. Investigation dependencies append their findings. */
function specHandedToYak(config: LoadedKilnConfig, world: World, job: Job): string {
  const base = readJobSpec(config.kilnDir, job);
  const sections: { title: string; markdown: string }[] = [];
  for (const depId of job.dependsOn ?? []) {
    const dep = world.jobs.get(depId);
    if (!dep || dep.workflow !== INVESTIGATION_WORKFLOW) continue;
    const path = findingsFilePath(config.kilnDir, dep.id);
    if (!existsSync(path)) {
      throw new Error(
        `Job ${job.id} depends on investigation ${dep.id} (${dep.title}), which has no findings file at ${path}.`,
      );
    }
    sections.push({ title: dep.title, markdown: readFileSync(path, "utf8") });
  }
  const noted = withReviseNotes(appendInvestigationFindings(base, sections), reviseNotesSinceRun(readEvents(config.kilnDir, { warn: () => {} }), job.id));
  return noted;
}

/** Remote name the stacked pull request targets. Falls back to the local yak ref. */
function upstreamBranch(world: World, job: Job): string | undefined {
  const upstreamId = job.dependsOn?.[0];
  if (!upstreamId) return undefined;
  const upstream = world.observation.jobs.find((candidate) => candidate.jobId === upstreamId);
  if (!upstream?.run) return undefined;
  return upstream.delivery?.branch ?? `yak/${upstream.run.runId}`;
}

/** Local `yak/<run-id>` the stacked worktree is cut from. Yak owns that ref. */
function upstreamLocalBranch(world: World, job: Job): string | undefined {
  const upstreamId = job.dependsOn?.[0];
  if (!upstreamId) return undefined;
  const upstream = world.observation.jobs.find((candidate) => candidate.jobId === upstreamId);
  if (!upstream?.run) return undefined;
  return `yak/${upstream.run.runId}`;
}

function observedDelivery(
  kilnDir: string,
  host: KilnHost,
  checkout: string,
  jobId: string,
  runId: string | undefined,
  viewPullRequest = true,
): ObservedJob["delivery"] | undefined {
  const record = readDelivery(kilnDir, jobId);
  if (!record) return undefined;
  if (runId && record.runId !== runId) return undefined;
  let prState: PullRequestState | undefined;
  let merged = false;
  let viewError: string | undefined;
  // A cancelled job is no longer watched, so Kiln does not ask GitHub about it.
  if (record.prNumber && viewPullRequest) {
    try {
      const viewed = host.github.view(checkout, record.prNumber);
      prState = viewed.state;
      merged = isMerged(viewed);
    } catch (error) {
      viewError = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    branch: record.branch,
    ...(record.prNumber ? { prNumber: record.prNumber } : {}),
    ...(record.prUrl ? { prUrl: record.prUrl } : {}),
    merged,
    ...(prState ? { prState } : {}),
    ...(record.error && !record.prNumber ? { error: record.error } : {}),
    ...(viewError ? { viewError } : {}),
  };
}

/**
 * Attach a fix run id to an open round once its journal exists.
 * A fix run that the attempt ledger has already recorded is replaced by a
 * newer journal, so a retry does not stay pointed at the failed run.
 */
function bindOpenFixRuns(config: LoadedKilnConfig, world: World): void {
  const runs = scanRuns(config);
  for (const job of world.observation.jobs) {
    const ledger = readFeedbackLedger(config.kilnDir, job.jobId);
    if (!ledger || ledger === "corrupt") continue;
    const open = openFeedbackRound(ledger);
    if (!open) continue;
    const attempts = readAttemptLedger(config.kilnDir, job.jobId);
    const retired = new Set<string>();
    if (attempts && attempts !== "corrupt") {
      for (const id of attempts.ignoredRunIds ?? []) retired.add(id);
      for (const attempt of attempts.attempts) {
        if (attempt.runId) retired.add(attempt.runId);
      }
    }
    if (open.fixRunId && !retired.has(open.fixRunId)) continue;
    const baseRunId = readDelivery(config.kilnDir, job.jobId)?.runId;
    const settled = new Set(
      ledger.rounds.flatMap((round) =>
        round.outcome && round.fixRunId ? [round.fixRunId] : [],
      ),
    );
    const candidates = (runs.get(jobTag(job.jobId)) ?? []).filter((run) => {
      if (run.runId === baseRunId || settled.has(run.runId) || retired.has(run.runId)) return false;
      return true;
    });
    candidates.sort((left, right) => (left.runId < right.runId ? 1 : left.runId > right.runId ? -1 : 0));
    const next = candidates[0];
    if (!next) continue;
    open.fixRunId = next.runId;
    writeFeedbackLedger(config.kilnDir, ledger);
  }
}

/**
 * Fast-forward the open pull request branch to a fix run that finished ok.
 * A missing branch or a history that is not a descendant is ambiguous.
 * A rejected push that is not a fast-forward is ambiguous. Any other push
 * error is left for the next tick. Kiln does not force-push.
 */
function publishReadyFixes(config: LoadedKilnConfig, host: KilnHost, world: World): string[] {
  const notes: string[] = [];
  for (const job of world.observation.jobs) {
    if (job.cancelled || !job.fixAwaitingPublish || !job.run) continue;
    const ledger = readFeedbackLedger(config.kilnDir, job.jobId);
    if (!ledger || ledger === "corrupt") continue;
    const open = openFeedbackRound(ledger);
    if (!open || open.fixRunId !== job.run.runId) continue;
    const record = readDelivery(config.kilnDir, job.jobId);
    const checkout = job.run.checkout;
    const source = `yak/${job.run.runId}`;
    const worktree = join(checkout, ".yak", "worktrees", job.run.runId);
    const refusal = existsSync(worktree) ? hostGitRefusal(config, worktree) : undefined;
    if (refusal) {
      notes.push(`feedback ${job.jobId} not published: refusing to run git on the host after the agent: ${refusal}`);
      markFeedback(config.kilnDir, job.jobId, "feedback-ambiguous");
      continue;
    }
    if (existsSync(worktree)) {
      ensureFixTrailers(
        worktree,
        {
          jobId: job.jobId,
          round: open.round,
          promptsHash: hashForRun(config.kilnDir, job.jobId, job.run.runId),
          title: job.title,
        },
        open.headSha,
      );
    }
    if (!record?.branch) {
      notes.push(`feedback ${job.jobId} failed: no pull request branch to publish`);
      continue;
    }
    let sha: string;
    try {
      sha = host.git.revParse(checkout, source);
    } catch (error) {
      markFeedback(config.kilnDir, job.jobId, "feedback-ambiguous");
      notes.push(`feedback-ambiguous ${job.jobId}  ${errorMessage(error)}`);
      continue;
    }
    // What the agent said about each review thread, kept in the ledger whatever happens next.
    const buildResult = readLatestArtifact(join(checkout, ".runs", job.run.runId), "build");
    const threadResults = parseThreadResults(buildResult);
    const hasThreads = open.items.some((item) => item.threadId);
    if (hasThreads) applyThreadResults(open, threadResults, sha === open.headSha ? undefined : sha);
    if (sha === open.headSha && hasThreads && open.items.every((item) => item.threadId)) {
      // Nothing to commit because every thread was declined or left to the operator. That is an answer.
      const needsYou = open.items.some((item) => item.disposition?.status === "needs-you");
      open.outcome = "answered";
      writeFeedbackLedger(config.kilnDir, ledger);
      recordFeedbackOutcome(config.kilnDir, job.jobId, job.run.runId, open, "answered");
      if (needsYou) markFeedback(config.kilnDir, job.jobId, "feedback-needs-you");
      notes.push(`${needsYou ? "feedback-needs-you" : "feedback-answered"} ${job.jobId}  ${sha}`);
      continue;
    }
    if (sha === open.headSha) {
      // The agent committed nothing, so the head did not move and the same feedback would be seen again.
      // Settling the round as fixed left the job in review with red CI and no way out.
      open.outcome = "unchanged";
      writeFeedbackLedger(config.kilnDir, ledger);
      recordFeedbackOutcome(config.kilnDir, job.jobId, job.run.runId, open, "unchanged");
      markFeedback(config.kilnDir, job.jobId, "feedback-no-change");
      notes.push(`feedback-no-change ${job.jobId}  ${sha}`);
      continue;
    }
    const ancestor = host.git.isAncestor(checkout, open.headSha, sha);
    if (!ancestor) {
      markFeedback(config.kilnDir, job.jobId, "feedback-ambiguous");
      notes.push(`feedback-ambiguous ${job.jobId}  ${source} is not based on ${open.headSha}`);
      continue;
    }
    try {
      host.git.publishBranch(checkout, source, record.branch, record.base);
    } catch (error) {
      const message = errorMessage(error);
      if (isNonFastForward(message)) {
        markFeedback(config.kilnDir, job.jobId, "feedback-ambiguous");
        notes.push(`feedback-ambiguous ${job.jobId}  ${message}`);
      } else {
        notes.push(`feedback ${job.jobId} failed: ${message}`);
      }
      continue;
    }
    writeDelivery(config.kilnDir, {
      jobId: record.jobId,
      runId: record.runId,
      branch: record.branch,
      base: record.base,
      sha,
      pushed: true,
      ...(record.prNumber ? { prNumber: record.prNumber } : {}),
      ...(record.prUrl ? { prUrl: record.prUrl } : {}),
    });
    open.outcome = "pushed";
    const revisedSummary = parsePrSummary(buildResult);
    if (revisedSummary) open.prSummary = revisedSummary;
    if (open.trigger === "conflict") delete ledger.conflict;
    writeFeedbackLedger(config.kilnDir, ledger);
    recordFeedbackOutcome(config.kilnDir, job.jobId, job.run.runId, open, "pushed");
    if (open.trigger === "conflict") recordUpdated(config.kilnDir, job.jobId, open.headSha, sha, true);
    notes.push(`pushed ${job.jobId}  ${record.branch}  ${sha}`);
  }
  return notes;
}

/**
 * After a fix round, answer on the pull request: a reply in each thread the agent fixed or declined, resolve the
 * fixed ones, and keep one status comment. Only for a repo that turned `answerReviews` on, only once a round has
 * its outcome, and each thing at most once: what was posted is written to the ledger after every call, so a
 * failure retries on the next tick without repeating anything. A `needs-you` thread gets no reply.
 */
function answerReviewThreads(config: LoadedKilnConfig, host: KilnHost, world: World): string[] {
  const notes: string[] = [];
  const github = host.github;
  if (!github.replyToThread || !github.resolveThread || !github.upsertStatusComment) return notes;
  for (const job of world.observation.jobs) {
    if (job.cancelled || !answersReviews(config, job.repo)) continue;
    const prNumber = job.delivery?.prNumber;
    const checkout = config.repos[job.repo]?.path;
    if (!prNumber || !checkout) continue;
    const ledger = readFeedbackLedger(config.kilnDir, job.jobId);
    if (!ledger || ledger === "corrupt") continue;
    let changed = false;
    const failed = (what: string, error: unknown): void => {
      notes.push(`answer ${job.jobId} failed to ${what}: ${errorMessage(error)}`);
    };
    for (const round of ledger.rounds) {
      if (!round.outcome || round.outcome === "unchanged") continue;
      for (const item of round.items) {
        if (!item.threadId || !item.disposition) continue;
        const posted = item.posted ?? {};
        const body = threadReply(item.disposition);
        if (body && !posted.reply) {
          try {
            github.replyToThread({ checkout, threadId: item.threadId, body });
          } catch (error) {
            failed("reply in a thread", error);
            continue;
          }
          item.posted = { ...posted, reply: true };
          changed = true;
          writeFeedbackLedger(config.kilnDir, ledger);
        }
        const done = item.posted ?? posted;
        if (item.disposition.status === "fixed" && round.outcome === "pushed" && done.reply && !done.resolved) {
          try {
            github.resolveThread({ checkout, threadId: item.threadId });
          } catch (error) {
            failed("resolve a thread", error);
            continue;
          }
          item.posted = { ...done, resolved: true };
          changed = true;
          writeFeedbackLedger(config.kilnDir, ledger);
        }
      }
    }
    const body = statusBody(ledger);
    const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
    if (ledger.rounds.length > 0 && ledger.statusHash !== hash) {
      try {
        github.upsertStatusComment({ checkout, number: prNumber, marker: `${KILN_MARKER}status`, body });
        ledger.statusHash = hash;
        changed = true;
        writeFeedbackLedger(config.kilnDir, ledger);
      } catch (error) {
        failed("write the status comment", error);
      }
    }
    if (changed) notes.push(`answered ${job.jobId}  #${prNumber}`);
  }
  return notes;
}

/**
 * After a fix round pushed, replace the plain-language lead of the pull request body when the fix agent said its
 * change made the old one wrong. Only for a repo that turned `answerReviews` on, once per round, and only the
 * marked lead: a body with no marker (opened before this existed) or a lead someone edited is left as it is.
 * A failed read or write is tried again next tick.
 */
function reviseDescriptions(config: LoadedKilnConfig, host: KilnHost, world: World): string[] {
  const notes: string[] = [];
  const github = host.github;
  if (!github.readPullRequestBody || !github.writePullRequestBody) return notes;
  for (const job of world.observation.jobs) {
    if (job.cancelled || !answersReviews(config, job.repo)) continue;
    const prNumber = job.delivery?.prNumber;
    const checkout = config.repos[job.repo]?.path;
    if (!prNumber || !checkout) continue;
    const ledger = readFeedbackLedger(config.kilnDir, job.jobId);
    if (!ledger || ledger === "corrupt") continue;
    for (const round of ledger.rounds) {
      if (round.outcome !== "pushed" || !round.prSummary || round.summary) continue;
      try {
        const revision = reviseSummary(github.readPullRequestBody({ checkout, number: prNumber }), round.prSummary);
        if ("body" in revision) {
          github.writePullRequestBody({ checkout, number: prNumber, body: revision.body });
          round.summary = "revised";
          notes.push(`description revised ${job.jobId}  #${prNumber}`);
        } else {
          round.summary = "skipped";
          notes.push(`description left as is ${job.jobId}  #${prNumber}  (${revision.skipped})`);
        }
        writeFeedbackLedger(config.kilnDir, ledger);
      } catch (error) {
        notes.push(`description ${job.jobId} failed: ${errorMessage(error)}`);
      }
    }
  }
  return notes;
}

function hashForRun(kilnDir: string, jobId: string, runId: string): string {
  for (const event of readEvents(kilnDir, { warn: () => {} })) {
    if (event.job_id === jobId && event.run_id === runId && event.event === "run.started") {
      return event.properties.prompts_hash;
    }
  }
  return promptsHash("fix", kilnDir, jobId);
}

function isNonFastForward(message: string): boolean {
  return /non-fast-forward|\[rejected\]|failed to push some refs/i.test(message);
}

function recordFeedbackOutcome(
  kilnDir: string,
  jobId: string,
  runId: string,
  round: { round: number; trigger: FixTrigger; items: readonly unknown[] },
  outcome: "fixed" | "pushed" | "unchanged" | "answered",
): void {
  appendEvent(kilnDir, {
    job_id: jobId,
    run_id: runId,
    event: "pr.feedback",
    properties: {
      round: round.round,
      trigger: round.trigger,
      outcome,
      items: round.items.length,
      once: `pr.feedback:${round.round}:${outcome}`,
    },
  });
}

function recordUpdated(kilnDir: string, jobId: string, from: string, sha: string, agent: boolean): void {
  appendEvent(kilnDir, {
    job_id: jobId,
    event: "pr.updated",
    properties: { from, sha, agent, once: `pr.updated:${sha}` },
  });
}

/** An edit note the human left on the gate answer, when the answer file has one. */
function gateEdit(checkout: string, runId: string, stepId: string): { note?: string; edit?: string } {
  const paths = [
    join(checkout, ".runs", runId, "pending", `${stepId}.answer.json`),
    join(checkout, ".runs", runId, "artifacts", "approval.json"),
  ];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { note?: unknown; edit?: unknown };
      const note = typeof parsed.note === "string" ? parsed.note.trim() : "";
      const edit = typeof parsed.edit === "string" ? parsed.edit.trim() : "";
      if (!note && !edit) continue;
      return {
        ...(note ? { note: note.slice(0, 240) } : {}),
        ...(edit ? { edit: edit.slice(0, 240) } : {}),
      };
    } catch {
      // An unreadable answer is not an edit note.
    }
  }
  return {};
}

/**
 * Read each open pull request once per tick and attach a plan.
 * `readStatus` does not call this. A host with no feedback reader does not watch.
 */
function watchPullRequests(config: LoadedKilnConfig, world: World, host: KilnHost, now: Date): string[] {
  const notes: string[] = [];
  if (!host.feedback) return notes;
  for (const job of world.observation.jobs) {
    if (job.feedbackLedgerError && job.deliver === "pr" && job.delivery?.prNumber) {
      notes.push(`${job.feedbackLedgerError} ${job.jobId}`);
    }
    if (!shouldWatch(job) || !job.run) continue;
    const ledger = readFeedbackLedger(config.kilnDir, job.jobId);
    if (ledger === "corrupt") continue;
    let snapshot: PullRequestFeedback;
    try {
      snapshot = host.feedback.read(job.run.checkout, job.delivery?.prNumber ?? 0);
    } catch (error) {
      notes.push(`feedback ${job.jobId} failed: ${errorMessage(error)}`);
      continue;
    }
    if (snapshot.mergeable === "MERGEABLE" && ledger?.conflict) {
      delete ledger.conflict;
      writeFeedbackLedger(config.kilnDir, ledger);
      delete job.prConflict;
    }
    job.feedbackPlan = planFeedback({
      maxFixRounds: fixRoundsFor(config, job.repo),
      ledger,
      snapshot,
      reviewBots: reviewBotsFor(config, job.repo),
    });
    recordOwnedPullRequest(
      config,
      {
        jobId: job.jobId,
        repo: job.repo,
        prNumber: job.delivery?.prNumber ?? 0,
        headSha: snapshot.headSha,
        comments: snapshot.comments.map((comment) => ({
          id: comment.id,
          author: comment.author,
          body: comment.body,
          resolved: comment.resolved,
        })),
        reviews: snapshot.reviews.map((review) => ({
          id: review.id,
          author: review.author,
          body: review.body,
        })),
      },
      now,
    );
  }
  return notes;
}

/**
 * Bring each conflicting pull request up to date before decide runs.
 * A clean merge whose tests pass is pushed with no agent and opens no round.
 * Otherwise the plan becomes a conflict fix round, or `pr-conflict` when the
 * rounds are used. A thrown error is a note and the next tick asks again.
 */
function updateConflictingBranches(config: LoadedKilnConfig, world: World, host: KilnHost): string[] {
  const notes: string[] = [];
  for (const job of world.observation.jobs) {
    const plan = job.feedbackPlan;
    if (plan?.action !== "conflict") continue;
    job.feedbackPlan = { action: "none" };
    const record = readDelivery(config.kilnDir, job.jobId);
    const checkout = config.repos[job.repo]?.path;
    const base = plan.base ?? record?.base;
    if (!record?.branch || !checkout || !base) {
      notes.push(`conflict ${job.jobId} failed: no pull request branch or base`);
      continue;
    }
    appendEvent(config.kilnDir, {
      job_id: job.jobId,
      event: "pr.conflicted",
      properties: { headSha: plan.headSha, base, once: `pr.conflicted:${plan.headSha}` },
    });
    let result: ReturnType<KilnHost["git"]["mergeBaseIntoBranch"]>;
    try {
      result = host.git.mergeBaseIntoBranch(checkout, {
        branch: record.branch,
        base,
        headSha: plan.headSha,
        ...(config.repos[job.repo]?.test ? { test: config.repos[job.repo]?.test } : {}),
        timeoutMs: config.stallTimeoutMs,
      });
    } catch (error) {
      notes.push(`conflict ${job.jobId} failed: ${errorMessage(error)}`);
      continue;
    }
    const existing = readFeedbackLedger(config.kilnDir, job.jobId);
    if (existing === "corrupt") continue;
    const ledger: FeedbackLedger = existing ?? { jobId: job.jobId, rounds: [] };
    if (result.status === "pushed") {
      writeDelivery(config.kilnDir, { ...record, sha: result.sha, pushed: true });
      recordUpdated(config.kilnDir, job.jobId, plan.headSha, result.sha, false);
      if (ledger.conflict) {
        delete ledger.conflict;
        writeFeedbackLedger(config.kilnDir, ledger);
      }
      delete job.prConflict;
      notes.push(`merged ${base} into ${job.jobId}  ${record.branch}  ${result.sha}`);
      continue;
    }
    const files = result.status === "conflict" ? result.files : [];
    ledger.conflict = { headSha: plan.headSha, base, files };
    writeFeedbackLedger(config.kilnDir, ledger);
    job.prConflict = { base, files };
    if (roundsExhausted(ledger, fixRoundsFor(config, job.repo))) {
      job.feedbackPlan = { action: "exhaust", reason: "pr-conflict" };
      continue;
    }
    job.feedbackPlan = {
      action: "fix",
      headSha: plan.headSha,
      trigger: "conflict",
      items: [{ kind: "conflict", source: conflictSource(plan.headSha), summary: conflictSummary(base, result) }],
    };
  }
  return notes;
}

/**
 * Rerun each failing check once before it costs a round. A pass the second time was flaky and spends nothing; a
 * repeat failure then starts a round. The rerun is recorded in the ledger after it succeeds, so a failed call is
 * tried again next tick and a successful one is never repeated.
 */
function rerunFlakyChecks(config: LoadedKilnConfig, world: World, host: KilnHost): string[] {
  const notes: string[] = [];
  for (const job of world.observation.jobs) {
    const plan = job.feedbackPlan;
    if (plan?.action !== "rerun") continue;
    job.feedbackPlan = { action: "none" };
    const checkout = config.repos[job.repo]?.path;
    if (!checkout || !host.github.rerunFailedChecks) continue;
    const existing = readFeedbackLedger(config.kilnDir, job.jobId);
    if (existing === "corrupt") continue;
    const ledger: FeedbackLedger = existing ?? { jobId: job.jobId, rounds: [] };
    for (const check of plan.checks) {
      const runId = checkRunId(check.url);
      if (!runId) continue;
      try {
        host.github.rerunFailedChecks({ checkout, runId });
      } catch (error) {
        notes.push(`rerun ${job.jobId} failed for ${check.name}: ${errorMessage(error)}`);
        continue;
      }
      ledger.reruns = [...(ledger.reruns ?? []), check.source];
      writeFeedbackLedger(config.kilnDir, ledger);
      notes.push(`reran ${check.name} for ${job.jobId} before spending a round`);
    }
  }
  return notes;
}

function shouldWatch(job: ObservedJob): boolean {
  if (job.cancelled) return false;
  if (job.deliver !== "pr" || job.workflow === INVESTIGATION_WORKFLOW || job.workflow === REVIEW_WORKFLOW) return false;
  if (job.error || job.feedbackLedgerError || job.feedbackExhausted || job.feedbackAmbiguous) return false;
  if (job.fixInProgress || job.fixAwaitingPublish || job.launching) return false;
  if (!job.delivery?.prNumber) return false;
  if (job.delivery.merged || job.delivery.prState === "MERGED" || job.delivery.prState === "CLOSED") return false;
  return isLanded(job);
}

function markFeedback(
  kilnDir: string,
  jobId: string,
  reason: ExhaustReason | "feedback-ambiguous" | "feedback-no-change" | "feedback-needs-you",
): void {
  const existing = readFeedbackLedger(kilnDir, jobId);
  const ledger: FeedbackLedger = existing && existing !== "corrupt" ? existing : { jobId, rounds: [] };
  if (reason === "feedback-ambiguous") ledger.ambiguous = true;
  else ledger.exhausted = true;
  // The board names a conflict stop from `conflict`. Another cap stop is not about the base.
  if (reason === "feedback-exhausted") delete ledger.conflict;
  writeFeedbackLedger(kilnDir, ledger);
  appendEvent(kilnDir, {
    job_id: jobId,
    event: "needs-human",
    properties: { reason, once: `needs-human:${reason}` },
  });
}

/**
 * Open one feedback round and start the fix workflow on the pull request head.
 * The round is written only after that commit resolves, so a missing sha
 * retries on the next tick without consuming a round.
 */
function startFix(
  config: LoadedKilnConfig,
  world: World,
  job: Job,
  host: KilnHost,
  now: Date,
  sandboxFacts?: SandboxFacts,
): LaunchReport {
  const refused = claudeCredentialPreflight(process.env, config.adapter);
  if (refused) return { jobId: job.id, repo: job.repo, kind: "fix", output: refused };
  const observed = world.observation.jobs.find((candidate) => candidate.jobId === job.id);
  const plan = observed?.feedbackPlan;
  const repo = config.repos[job.repo];
  if (!repo || !plan || plan.action !== "fix") {
    return { jobId: job.id, repo: job.repo, output: `Job ${job.id} has no fix to start.` };
  }
  let headSha: string;
  try {
    headSha = resolveCommit(host, repo.path, plan.headSha);
  } catch (error) {
    return { jobId: job.id, repo: job.repo, output: errorMessage(error) };
  }
  const existing = readFeedbackLedger(config.kilnDir, job.id);
  const ledger: FeedbackLedger = existing && existing !== "corrupt" ? existing : { jobId: job.id, rounds: [] };
  if (openFeedbackRound(ledger)) {
    return { jobId: job.id, repo: job.repo, output: `Job ${job.id} already has an open fix round.` };
  }
  const round = ledger.rounds.length + 1;
  ledger.rounds.push({
    round,
    headSha,
    trigger: plan.trigger,
    items: plan.items,
    at: now.toISOString(),
  });
  writeFeedbackLedger(config.kilnDir, ledger);
  appendEvent(config.kilnDir, {
    job_id: job.id,
    event: "pr.feedback",
    properties: {
      round,
      trigger: plan.trigger,
      items: plan.items.length,
      once: `pr.feedback:${round}:open`,
    },
  });
  let specText: string;
  try {
    specText = feedbackSpec(specHandedToYak(config, world, job), plan.items, ledger.conflict?.base, currentPrSummary(config, job));
  } catch (error) {
    const message = errorMessage(error);
    writeLaunchError(config.kilnDir, job.id, message);
    const logPath = join(config.kilnDir, "logs", `${jobBasename(job.id)}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, `${message}\n`);
    writeBreadcrumb(breadcrumbPath(config.kilnDir, job.id), { jobId: job.id, pid: 0, logPath });
    return { jobId: job.id, repo: job.repo, kind: "fix", output: message };
  }
  const report = launchFixRun(config, job, host, repo.path, headSha, specText, round, sandboxFacts);
  return { ...report, output: `round ${round}\n${report.output}` };
}

/** Relaunch the open fix round. Does not append a round. Failures become a dead launch so retry can see them. */
function launchOpenFix(
  config: LoadedKilnConfig,
  world: World,
  job: Job,
  host: KilnHost,
  checkout: string,
  open: FeedbackLedger["rounds"][number],
  sandboxFacts?: SandboxFacts,
): LaunchReport {
  let specText: string;
  let headSha: string;
  try {
    clearLaunchError(config.kilnDir, job.id);
    specText = feedbackSpec(specHandedToYak(config, world, job), open.items, conflictBase(config.kilnDir, job.id), currentPrSummary(config, job));
    headSha = resolveCommit(host, checkout, open.headSha);
  } catch (error) {
    const message = errorMessage(error);
    writeLaunchError(config.kilnDir, job.id, message);
    const logPath = join(config.kilnDir, "logs", `${jobBasename(job.id)}.log`);
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(logPath, `${message}\n`);
    writeBreadcrumb(breadcrumbPath(config.kilnDir, job.id), { jobId: job.id, pid: 0, logPath });
    return { jobId: job.id, repo: job.repo, kind: "fix", output: message };
  }
  return launchFixRun(config, job, host, checkout, headSha, specText, open.round, sandboxFacts);
}

/**
 * The plain-language lead the pull request body opens with now: the last one a fix round replaced it with, else the
 * approver's. Undefined when there is none, and then the fix agent is shown nothing to revise.
 */
function currentPrSummary(config: LoadedKilnConfig, job: Job): string | undefined {
  const ledger = readFeedbackLedger(config.kilnDir, job.id);
  if (ledger && ledger !== "corrupt") {
    const revised = [...ledger.rounds].reverse().find((round) => round.summary === "revised" && round.prSummary);
    if (revised) return revised.prSummary;
  }
  const checkout = config.repos[job.repo]?.path;
  const runId = readDelivery(config.kilnDir, job.id)?.runId;
  return checkout && runId ? approverNotes({ checkout, runId }).prSummary : undefined;
}

function conflictBase(kilnDir: string, jobId: string): string | undefined {
  const ledger = readFeedbackLedger(kilnDir, jobId);
  if (ledger && ledger !== "corrupt" && ledger.conflict) return ledger.conflict.base;
  return readDelivery(kilnDir, jobId)?.base;
}

function resolveCommit(host: KilnHost, checkout: string, sha: string): string {
  try {
    return host.git.revParse(checkout, sha);
  } catch {
    host.git.fetch(checkout);
    return host.git.revParse(checkout, sha);
  }
}

/** `workflows/fix.yaml` on `headSha`. Commits on `yak/<run-id>`. Does not push. */
function launchFixRun(
  config: LoadedKilnConfig,
  job: Job,
  host: KilnHost,
  checkout: string,
  headSha: string,
  specText: string,
  round: number,
  sandboxFacts?: SandboxFacts,
): LaunchReport {
  const refused = claudeCredentialPreflight(process.env, config.adapter);
  if (refused) return { jobId: job.id, repo: job.repo, kind: "fix", output: refused };
  const sourceWorkflow = readFileSync(assertWorkflowName("fix", config.overlay.workflowsDir), "utf8");
  const held = settleLaunchPrecondition(config, job, sourceWorkflow);
  if (held) return { ...held, kind: "fix" };
  const workflow = materializeWorkflow(config.kilnDir, job.id, "fix", materializeOptions(config, "fix"));
  const repo = config.repos[job.repo];
  const logPath = join(config.kilnDir, "logs", `${jobBasename(job.id)}.log`);
  mkdirSync(dirname(logPath), { recursive: true });
  const blocked = commitAgentSandbox(config, job.id, "fix", workflow, logPath, sandboxFacts);
  if (blocked) return { jobId: job.id, repo: job.repo, kind: "fix", output: blocked };
  const skills = skillDirBlock(config, job.id, logPath, workflow);
  if (skills) return { jobId: job.id, repo: job.repo, kind: "fix", output: skills };
  const hash = promptsHash("fix", config.kilnDir, job.id);
  ensureCheckoutExcludes(checkout);
  const input = workflowInputs(sourceWorkflow, {
    title: job.title,
    specText,
    runNonce: randomUUID(),
    baseRef: headSha,
  });
  const args = agentArgs(config, job, workflow, headSha, input);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(repo?.test ? { KILN_TEST: repo.test } : {}),
    KILN_TASK_TITLE: job.title,
    KILN_JOB: job.id,
    KILN_ROUND: String(round),
    KILN_PROMPTS_HASH: hash,
    KILN_VERIFY_WRAPPER: join(packageRoot(), "dist", "truncate-output.js"),
  };
  return spawnLogged(config, host, {
    jobId: job.id,
    repo: job.repo,
    kind: "fix",
    cwd: checkout,
    args,
    env,
    logPath,
  });
}

/**
 * What a command step needs to call back into Kiln: the job, this CLI, and the config it
 * was started with. Steps use these as `node "$KILN_CLI" <subcommand> "$KILN_JOB"`.
 */
function kilnStepEnv(config: LoadedKilnConfig, jobId: string): Record<string, string> {
  return {
    KILN_JOB: jobId,
    KILN_CLI: join(packageRoot(), "dist", "cli.js"),
    KILN_CONFIG: config.configPath,
  };
}

/**
 * Names why a sandboxed workflow cannot launch. Does not write a round or a
 * breadcrumb. `undefined` when this workflow stays on the host or the checks pass.
 */
function sandboxBlock(
  config: LoadedKilnConfig,
  workflowName: string,
  sandboxFacts?: SandboxFacts,
): string | undefined {
  const sandbox = resolveSandbox(config.sandbox, config.workflowSandbox[workflowName]);
  if (sandbox.mode === "off") return undefined;
  const checked =
    sandboxFacts ??
    (sandbox.mode === "microvm"
      ? probeSandboxEnvironment(process.env, [], [sandbox.image ?? MICROVM_CHECKPOINT])
      : probeSandboxEnvironment(process.env, [PROXY_SANDBOX_IMAGE, sandbox.image ?? AGENT_SANDBOX_IMAGE]));
  return sandboxPreflightFor(sandbox, config.adapter, checked);
}

/** Overlay options, plus the host-commit note when this workflow runs agents in a microVM. */
function materializeOptions(config: LoadedKilnConfig, workflowName: string): MaterializeOptions {
  const microvm = resolveSandbox(config.sandbox, config.workflowSandbox[workflowName]).mode === "microvm";
  return { ...overlayMaterialize(config), ...(microvm ? { hostCommits: true } : {}) };
}

/** Materialize options for a launch: the overlay workflows, prompts and skills, plus the shipped skills. */
export function overlayMaterialize(config: LoadedKilnConfig): MaterializeOptions {
  return {
    workflowsDir: config.overlay.workflowsDir,
    promptsDir: config.overlay.promptsDir,
    ...(config.reviewPrompt ? { reviewPrompt: config.reviewPrompt } : {}),
    ...(config.overlay.skillDirs.length > 0 ? { skillDirs: config.overlay.skillDirs } : {}),
    ...(builtinSkillsDir() ? { builtinSkillDirs: [builtinSkillsDir() as string] } : {}),
  };
}

/**
 * Refuse a claude-code launch whose skill directories the installed yak would
 * drop while loading workflow YAML. Mock runs and launches with no skill
 * directories are unchanged.
 */
function skillDirBlock(
  config: LoadedKilnConfig,
  jobId: string,
  logPath: string,
  workflowPath: string,
): string | undefined {
  if (config.adapter !== "claude-code") return undefined;
  let message: string | undefined;
  if (config.overlay.skillDirs.length > 0 && !installedYakLoadsSkillDirs()) {
    message =
      "Installed @lchase/yak does not load agent.skillDirs, so local skills would be ignored. Upgrade @lchase/yak before launching with skill directories configured.";
  } else if (workflowNamesSkills(readFileSync(workflowPath, "utf8")) && !installedYakLoadsSkills()) {
    message =
      "Installed @lchase/yak does not load agent.skills, so a step's skill list would be ignored. Upgrade @lchase/yak before launching this workflow.";
  }
  if (!message) return undefined;
  writeLaunchError(config.kilnDir, jobId, message);
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, `${message}\n`);
  return message;
}

function commitAgentSandbox(
  config: LoadedKilnConfig,
  jobId: string,
  workflowName: string,
  workflowPath: string,
  logPath: string,
  sandboxFacts?: SandboxFacts,
): string | undefined {
  const sandbox = resolveSandbox(config.sandbox, config.workflowSandbox[workflowName]);
  if (sandbox.mode === "off") return undefined;
  writeFileSync(workflowPath, injectAgentSandbox(readFileSync(workflowPath, "utf8"), sandbox));
  const problem = sandboxBlock(config, workflowName, sandboxFacts);
  if (!problem) return undefined;
  writeLaunchError(config.kilnDir, jobId, problem);
  writeFileSync(logPath, `${problem}\n`);
  return problem;
}

function agentArgs(
  config: LoadedKilnConfig,
  job: Job,
  workflow: string,
  headSha: string,
  input: Record<string, string>,
): string[] {
  const args = [
    yakCliPath(),
    "run",
    workflow,
    "--adapter",
    config.adapter,
    "--isolation",
    "worktree",
    "--from",
    headSha,
    "--tag",
    jobTag(job.id),
  ];
  for (const [key, value] of Object.entries(input)) {
    args.push("--input", `${key}=${value}`);
  }
  return args;
}

function spawnLogged(
  config: LoadedKilnConfig,
  host: KilnHost,
  spec: {
    jobId: string;
    repo: string;
    kind?: "fix";
    cwd: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    logPath: string;
  },
): LaunchReport {
  const crumbPath = breadcrumbPath(config.kilnDir, spec.jobId);
  writeBreadcrumb(crumbPath, { jobId: spec.jobId, pid: 0, logPath: spec.logPath });
  const logFd = openSync(spec.logPath, "a");
  try {
    const started = spawnAgent(host, { cwd: spec.cwd, args: spec.args, env: spec.env, logFd });
    const pid = started.pid ?? 0;
    writeBreadcrumb(crumbPath, { jobId: spec.jobId, pid, logPath: spec.logPath });
    return {
      jobId: spec.jobId,
      repo: spec.repo,
      ...(spec.kind ? { kind: spec.kind } : {}),
      output: `pid ${pid}\nlog ${spec.logPath}`,
    };
  } catch (error) {
    writeFileSync(spec.logPath, `${errorMessage(error)}\n`);
    return {
      jobId: spec.jobId,
      repo: spec.repo,
      ...(spec.kind ? { kind: spec.kind } : {}),
      output: `pid 0\nlog ${spec.logPath}`,
    };
  } finally {
    closeSync(logFd);
  }
}

function spawnAgent(host: KilnHost, spec: AgentStart): { pid: number } {
  if (host.startAgent) return host.startAgent(spec);
  const child = spawn(process.execPath, spec.args, {
    cwd: spec.cwd,
    detached: true,
    stdio: ["ignore", spec.logFd, spec.logFd],
    env: spec.env,
  });
  child.unref();
  return { pid: child.pid ?? 0 };
}

/** Jobs `decide` would launch, starting at `first`, in launch order. */
function launchQueue(world: World, first: Job, now: Date): Job[] {
  const ordered = launchOrder(world.observation, now)
    .map((entry) => entry.job)
    .filter((job) => canLaunch(job, world.observation));
  const start = ordered.findIndex((job) => job.jobId === first.id);
  const slice = start >= 0 ? ordered.slice(start) : ordered;
  const jobs: Job[] = [];
  for (const observed of slice) {
    const job = world.jobs.get(observed.jobId);
    if (!job) {
      throw new Error(`Tick planned a launch for ${observed.jobId}, which is not in the observed jobs.`);
    }
    jobs.push(job);
  }
  return jobs.length > 0 ? jobs : [first];
}

function queueFields(events: ReturnType<typeof readEvents>, jobId: string): { held?: true; prioritizedIndex?: number } {
  const controls = queueControls(events, jobId);
  return {
    ...(controls.held ? { held: true } : {}),
    ...(controls.prioritizedIndex !== undefined ? { prioritizedIndex: controls.prioritizedIndex } : {}),
  };
}

function launchBlockField(events: ReturnType<typeof readEvents>, jobId: string): { launchBlock?: LaunchBlock } {
  const launchBlock = activeLaunchBlock(events, jobId);
  return launchBlock ? { launchBlock } : {};
}

interface ConfigBlock {
  reason: string;
  log: string;
  fix: LaunchFix;
}

/**
 * Launch-time config preconditions. A miss is `launch.blocked`, not a launch
 * error: the job stays queued, attempts are untouched, and the next tick
 * tries again. Add the next check here.
 */
function configLaunchBlock(config: LoadedKilnConfig, job: Job, workflowYaml: string): ConfigBlock | undefined {
  if (!workflowNeedsTestCommand(workflowYaml)) return undefined;
  if (config.repos[job.repo]?.test?.trim()) return undefined;
  return {
    reason: `${job.repo} has no test command`,
    log: `Repo ${job.repo} has no test command. Set repos.${job.repo}.test. The feature workflow refuses to run an empty KILN_TEST.`,
    fix: { kind: "repo-setting", repo: job.repo, field: "test" },
  };
}

/** Record a new block, or clear blocks once every precondition passes. */
function settleLaunchPrecondition(
  config: LoadedKilnConfig,
  job: Job,
  workflowYaml: string,
): LaunchReport | undefined {
  const block = configLaunchBlock(config, job, workflowYaml);
  if (block) {
    recordLaunchBlock(config.kilnDir, job.id, block);
    return { jobId: job.id, repo: job.repo, output: block.reason, blocked: true };
  }
  clearLaunchBlocks(config.kilnDir, job.id);
  return undefined;
}

/** Append and log only when this job does not already have the same active block. */
function recordLaunchBlock(kilnDir: string, jobId: string, block: ConfigBlock): void {
  const current = activeLaunchBlocks(readEvents(kilnDir, { warn: () => {} }), jobId);
  const same = current.some(
    (active) =>
      active.reason === block.reason &&
      active.fix.kind === block.fix.kind &&
      active.fix.repo === block.fix.repo &&
      active.fix.field === block.fix.field,
  );
  if (same) return;
  appendEvent(kilnDir, {
    job_id: jobId,
    event: "launch.blocked",
    properties: { reason: block.reason, fix: block.fix },
  });
  process.stderr.write(`tick: ${block.log}\n`);
}

function clearLaunchBlocks(kilnDir: string, jobId: string): void {
  const active = activeLaunchBlocks(readEvents(kilnDir, { warn: () => {} }), jobId);
  for (const block of active) {
    appendEvent(kilnDir, {
      job_id: jobId,
      event: "launch.cleared",
      properties: { reason: block.reason },
    });
  }
}

function launchJob(
  config: LoadedKilnConfig,
  world: World,
  job: Job,
  host: KilnHost,
  sandboxFacts?: SandboxFacts,
): LaunchReport {
  const refused = claudeCredentialPreflight(process.env, config.adapter);
  if (refused) return { jobId: job.id, repo: job.repo, output: refused };
  const repo = config.repos[job.repo];
  if (!repo) {
    throw new Error(`Repo ${job.repo} is not registered. Run kiln repo add ${job.repo} <path>.`);
  }
  const feedback = readFeedbackLedger(config.kilnDir, job.id);
  const open = feedback && feedback !== "corrupt" ? openFeedbackRound(feedback) : undefined;
  if (open) return launchOpenFix(config, world, job, host, repo.path, open, sandboxFacts);
  const sourceWorkflow = readFileSync(assertWorkflowName(job.workflow, config.overlay.workflowsDir), "utf8");
  const held = settleLaunchPrecondition(config, job, sourceWorkflow);
  if (held) return held;
  const testCommand = repo.test;
  const workflow = materializeWorkflow(config.kilnDir, job.id, job.workflow, materializeOptions(config, job.workflow));
  const logPath = join(config.kilnDir, "logs", `${jobBasename(job.id)}.log`);
  mkdirSync(dirname(logPath), { recursive: true });
  ensureCheckoutExcludes(repo.path);

  let baseSha: string;
  let specText: string;
  /** Base commit the review workflow's host `diff` step compares the pull request head against. */
  let reviewBase: string | undefined;
  /** Pull request number the review workflow's host `comments` step reads existing comments from. */
  let reviewPr: number | undefined;
  try {
    clearLaunchError(config.kilnDir, job.id);
    const blocked = commitAgentSandbox(config, job.id, job.workflow, workflow, logPath, sandboxFacts);
    if (blocked) return { jobId: job.id, repo: job.repo, output: blocked };
    const skills = skillDirBlock(config, job.id, logPath, workflow);
    if (skills) return { jobId: job.id, repo: job.repo, output: skills };
    assertStackTarget(world, job);
    const pinned = reviewHeadOf(job);
    if (pinned) {
      const number = Number(job.source?.ref.split(":")[2]);
      if (Number.isInteger(number) && number > 0) {
        ensureReviewHead(repo.path, number, pinned);
        reviewPr = number;
      }
      baseSha = resolveCommit(host, repo.path, pinned);
      reviewBase = resolveLaunchBase({
        checkout: repo.path,
        deliver: "pr",
        stack: false,
        ...(repo.base ? { configuredBase: repo.base } : {}),
        git: host.git,
      });
    } else {
      baseSha = resolveLaunchBase({
        checkout: repo.path,
        deliver: repo.deliver,
        stack: job.stack === true,
        ...(repo.base ? { configuredBase: repo.base } : {}),
        ...(job.stack ? { upstreamBranch: upstreamLocalBranch(world, job) } : {}),
        git: host.git,
      });
    }
    specText = specHandedToYak(config, world, job);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeLaunchError(config.kilnDir, job.id, message);
    writeFileSync(logPath, `${message}\n`);
    return { jobId: job.id, repo: job.repo, output: message };
  }

  const input = workflowInputs(sourceWorkflow, {
    title: job.title,
    specText,
    runNonce: randomUUID(),
    baseRef: baseSha,
  });
  const args = agentArgs(config, job, workflow, baseSha, input);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KILN_TEST: testCommand,
    KILN_TASK_TITLE: job.title,
    KILN_VERIFY_WRAPPER: join(packageRoot(), "dist", "truncate-output.js"),
    ...kilnStepEnv(config, job.id),
    // A microVM agent cannot write git state, so verify commits what the agent wrote first.
    ...(resolveSandbox(config.sandbox, config.workflowSandbox[job.workflow]).mode === "microvm"
      ? { KILN_COMMIT_BEFORE_VERIFY: "1" }
      : {}),
    ...(reviewBase ? { KILN_REVIEW_BASE: reviewBase } : {}),
    ...(reviewPr ? { KILN_REVIEW_PR: String(reviewPr) } : {}),
  };
  return spawnLogged(config, host, { jobId: job.id, repo: job.repo, cwd: repo.path, args, env, logPath });
}

interface LoadedJob {
  meta: { jobId: string; error?: string };
  job?: Job;
}

function loadJobs(config: LoadedKilnConfig): LoadedJob[] {
  if (!existsSync(config.jobsDir)) return [];
  return readdirSync(config.jobsDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => loadJobFile(join(config.jobsDir, name)));
}

function loadJobFile(file: string): LoadedJob {
  const fileId = basename(file, ".json");
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { meta: { jobId: fileId, error: errorMessage(error) } };
  }
  const parsed = JobSchema.safeParse(raw);
  if (!parsed.success) {
    return { meta: { jobId: fileId, error: parsed.error.message } };
  }
  const job = parsed.data;
  if (`${jobBasename(job.id)}.json` !== basename(file)) {
    return {
      meta: {
        jobId: job.id,
        error: `Job file ${basename(file)} does not match id ${job.id}.`,
      },
    };
  }
  if ("state" in (raw as Record<string, unknown>)) {
    return { meta: { jobId: job.id, error: "Job state is derived and must not be stored." } };
  }
  return { meta: { jobId: job.id }, job };
}

function scanRuns(config: LoadedKilnConfig): Map<string, ObservedRun[]> {
  const jobs = new Map<string, Job>();
  for (const entry of loadJobs(config)) {
    if (entry.job) jobs.set(entry.job.id, entry.job);
  }
  const byTag = new Map<string, ObservedRun[]>();
  for (const repo of Object.values(config.repos)) {
    for (const runDir of listRunDirs(repo.path)) {
      const { events, status } = readRunJournal(runDir);
      const started = events.find((event) => event.t === "run.started");
      if (!started?.tag || !parseJobTag(started.tag)) continue;
      const runId = basename(runDir);
      const jobId = parseJobTag(started.tag);
      if (jobId) {
        const job = jobs.get(jobId);
        const testCommand = job ? config.repos[job.repo]?.test : undefined;
        projectRunJournal({
          kilnDir: config.kilnDir,
          jobId,
          runId,
          runDir,
          workflow: job?.workflow ?? "",
          repo: job?.repo ?? "",
          ...(testCommand ? { testCommand } : {}),
          events,
        });
      }
      const gateDecision = readApproveDecision(runDir);
      const title = readRunTitle(runDir);
      const finished = [...events].reverse().find((event) => event.t === "run.finished");
      const stepPlan = readRunStepPlan(runDir);
      const stepEvents = stepEventsFrom(events);
      const sandboxError = sandboxFailureDetail(stepEvents);
      const cost = costFromJournal(events);
      const pid = livePid(events);
      const activityMs = later(
        eventActivityMs(events) ?? fileMtimeMs(join(runDir, "journal.jsonl")),
        newestMtimeMs(join(runDir, "sessions")),
      );
      const finishedReason =
        finished && typeof finished.reason === "string" ? finished.reason : undefined;
      const run: ObservedRun = {
        runId,
        checkout: repo.path,
        status,
        gates: status === "suspended" ? openGates(runDir, events) : [],
        ...(gateDecision ? { gateDecision } : {}),
        ...(title ? { title } : {}),
        ...(typeof started?.at === "string" ? { startedAt: started.at } : {}),
        ...(typeof finished?.at === "string" ? { finishedAt: finished.at } : {}),
        ...(stepPlan.length > 0 ? { stepPlan } : {}),
        ...(stepEvents.length > 0 ? { stepEvents } : {}),
        ...(pid !== undefined ? { pid } : {}),
        ...(activityMs !== undefined ? { activityMs } : {}),
        ...(finishedReason ? { finishedReason } : {}),
        ...(sandboxError ? { sandboxError } : {}),
        cost,
      };
      const list = byTag.get(started.tag) ?? [];
      list.push(run);
      byTag.set(started.tag, list);
    }
  }
  return byTag;
}

function stepEventsFrom(events: JournalEvent[]): StepEvent[] {
  const found: StepEvent[] = [];
  for (const event of events) {
    if (event.t !== "step.started" && event.t !== "step.completed" && event.t !== "step.failed") continue;
    if (!event.stepId) continue;
    const failure = event.t === "step.failed" ? formatFailure(event.failure) : undefined;
    found.push({
      t: event.t,
      stepId: event.stepId,
      ...(failure?.detail ? { detail: failure.detail } : {}),
      ...(failure?.reason ? { failureReason: failure.reason } : {}),
    });
  }
  return found;
}

function formatFailure(failure: JournalEvent["failure"]): { detail?: string; reason?: string } | undefined {
  if (!failure) return undefined;
  const detail = typeof failure.detail === "string" ? failure.detail.trim() : "";
  const reason = typeof failure.reason === "string" ? failure.reason.trim() : "";
  const text = detail && reason ? `${detail} (${reason})` : detail || reason;
  if (!text && !reason) return undefined;
  return {
    ...(text ? { detail: text } : {}),
    ...(reason ? { reason } : {}),
  };
}

function readRunStepPlan(runDir: string): string[] {
  const file = join(runDir, "workflow.json");
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { steps?: unknown };
    return leafStepIds(parsed.steps);
  } catch {
    return [];
  }
}

/**
 * A run waiting at a gate does not change, but every status read asked git for its diff on the main thread
 * (10-50 ms each, up to 5 s). Pages poll every few seconds: answer from the last read for this long.
 */
const DIFF_SUMMARY_TTL_MS = 10_000;
const diffSummaries = new Map<string, { at: number; value: string | undefined }>();

function readDiffSummary(config: LoadedKilnConfig, checkout: string, runId: string): string | undefined {
  const worktree = join(checkout, ".yak", "worktrees", runId);
  if (existsSync(worktree) && !hostGitRefusal(config, worktree)) {
    const result = spawnSync("git", ["diff", "--stat", "HEAD"], {
      cwd: worktree,
      encoding: "utf8",
      timeout: 5_000,
    });
    const text = result.status === 0 ? result.stdout.trim() : "";
    if (text) return clipText(text, 1500);
  }
  return readBuildSummary(join(checkout, ".runs", runId));
}

function readBuildSummary(runDir: string): string | undefined {
  const dir = join(runDir, "artifacts");
  if (!existsSync(dir)) return undefined;
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return undefined;
  }
  let best: { iter: number; file: string } | undefined;
  for (const file of files) {
    const match = /^build(?:\.(\d+))?\.json$/.exec(file);
    if (!match) continue;
    const iter = match[1] ? Number(match[1]) : 0;
    if (!best || iter >= best.iter) best = { iter, file };
  }
  if (!best) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(join(dir, best.file), "utf8")) as { summary?: unknown };
    if (typeof parsed.summary !== "string" || !parsed.summary.trim()) return undefined;
    return clipText(parsed.summary.trim(), 280);
  } catch {
    return undefined;
  }
}

function readLogTail(logPath: string | undefined): string | undefined {
  if (!logPath) return undefined;
  let size: number;
  try {
    size = statSync(logPath).size;
  } catch {
    return undefined;
  }
  if (size <= 0) return undefined;
  const take = Math.min(size, 64_000);
  let fd: number | undefined;
  try {
    fd = openSync(logPath, "r");
    const buffer = Buffer.alloc(take);
    readSync(fd, buffer, 0, take, size - take);
    const text = buffer.toString("utf8");
    const lines = text.split(/\r?\n/);
    if (size > take) lines.shift();
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const tail = lines.slice(-40).join("\n").trim();
    return tail || undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Prefer a run that is not already a recorded failure, so a retry is visible
 * even when its id does not sort after the failed one. Otherwise keep the
 * latest id, which is what a single-run job has always shown.
 */
function selectJobRun(
  runs: ObservedRun[],
  ledger: AttemptLedger | undefined,
  feedback: FeedbackLedger | undefined,
  baseRunId: string | undefined,
): { run?: ObservedRun; retired: boolean; fixInProgress: boolean; fixAwaitingPublish: boolean } {
  const settled = new Set<string>();
  for (const round of feedback?.rounds ?? []) {
    if (round.outcome && round.fixRunId) settled.add(round.fixRunId);
  }
  const ignored = new Set(ledger?.ignoredRunIds ?? []);
  const failed = new Set((ledger?.attempts ?? []).flatMap((attempt) => (attempt.runId ? [attempt.runId] : [])));
  const open = openFeedbackRound(feedback);
  if (open) {
    const bound =
      open.fixRunId && !ignored.has(open.fixRunId) && !failed.has(open.fixRunId) ? open.fixRunId : undefined;
    const fixRuns = runs.filter((run) => {
      if (settled.has(run.runId) || ignored.has(run.runId)) return false;
      if (bound) return run.runId === bound;
      if (failed.has(run.runId)) return false;
      return baseRunId ? run.runId !== baseRunId : true;
    });
    fixRuns.sort((left, right) => (left.runId < right.runId ? 1 : left.runId > right.runId ? -1 : 0));
    const fix = fixRuns[0];
    if (fix) {
      const retired = failed.has(fix.runId);
      return {
        run: fix,
        retired,
        fixInProgress: true,
        fixAwaitingPublish: fix.status === "ok" && !retired,
      };
    }
    return { retired: false, fixInProgress: true, fixAwaitingPublish: false };
  }
  const picked = selectRun(
    runs.filter((run) => !settled.has(run.runId)),
    ledger,
  );
  return { ...picked, fixInProgress: false, fixAwaitingPublish: false };
}

function selectRun(runs: ObservedRun[], ledger: AttemptLedger | undefined): { run?: ObservedRun; retired: boolean } {
  const ignored = new Set(ledger?.ignoredRunIds ?? []);
  const failed = new Set(
    (ledger?.attempts ?? []).flatMap((attempt) => (attempt.runId ? [attempt.runId] : [])),
  );
  const visible = runs.filter((run) => !ignored.has(run.runId));
  visible.sort((left, right) => (left.runId < right.runId ? 1 : left.runId > right.runId ? -1 : 0));
  const fresh = visible.filter((run) => !failed.has(run.runId));
  if (fresh[0]) return { run: fresh[0], retired: false };
  if (visible[0]) return { run: visible[0], retired: true };
  return { retired: false };
}

function later(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.max(left, right);
}

function eventActivityMs(events: JournalEvent[]): number | undefined {
  let latest: number | undefined;
  for (const event of events) {
    if (!event.at) continue;
    const parsed = Date.parse(event.at);
    if (!Number.isFinite(parsed)) continue;
    if (latest === undefined || parsed > latest) latest = parsed;
  }
  return latest;
}

function listRunDirs(checkout: string): string[] {
  const runsDir = join(checkout, ".runs");
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(runsDir, entry.name));
}

function readJournal(runDir: string): JournalEvent[] {
  const file = join(runDir, "journal.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => line.trim());
  const events: JournalEvent[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    try {
      events.push(JSON.parse(line) as JournalEvent);
    } catch (error) {
      if (index === lines.length - 1) continue;
      throw new Error(`Could not read ${file}: ${errorMessage(error)}`);
    }
  }
  return events;
}

/** Latest `run.resumed` pid, else `run.started`. Same rule as yak's livePidFromJournal. */
function livePid(events: JournalEvent[]): number | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.t === "run.resumed" && typeof event.pid === "number") return event.pid;
  }
  const started = events.find((event) => event.t === "run.started");
  return typeof started?.pid === "number" ? started.pid : undefined;
}

/**
 * Reads a run's journal and classifies it. A run that writes `run.finished` and exits between the read and the pid
 * check would look dead, so a dead run is read once more: its pid is gone, so any final line is already on disk.
 */
function readRunJournal(runDir: string): { events: JournalEvent[]; status: RunStatus } {
  const events = readJournal(runDir);
  const status = classify(events);
  if (status !== "dead") return { events, status };
  const again = readJournal(runDir);
  return { events: again, status: classify(again) };
}

function classify(events: JournalEvent[]): RunStatus {
  const last = events.at(-1);
  if (
    last?.t === "run.finished" &&
    (last.status === "ok" || last.status === "failed" || last.status === "suspended")
  ) {
    return last.status;
  }
  const pid = livePid(events);
  if (pid === undefined || !pidAlive(pid)) return "dead";
  return "alive";
}

function readApproveDecision(runDir: string): "approve" | "reject" | undefined {
  const file = join(runDir, "artifacts", "approval.json");
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { decision?: unknown };
    if (parsed.decision === "approve" || parsed.decision === "reject") return parsed.decision;
  } catch {
    // A partial artifact is not a decision.
  }
  return undefined;
}

function readRunTitle(runDir: string): string | undefined {
  const file = join(runDir, "artifacts", "input.json");
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { title?: unknown };
    return typeof parsed.title === "string" && parsed.title.length > 0 ? parsed.title : undefined;
  } catch {
    return undefined;
  }
}

function openGates(runDir: string, events: JournalEvent[]): ObservedGate[] {
  const open = new Map<string, boolean>();
  for (const event of events) {
    if (event.t === "gate.opened" && event.stepId) open.set(event.stepId, true);
    else if (event.t === "gate.answered" && event.stepId) open.set(event.stepId, false);
  }
  const gates: ObservedGate[] = [];
  for (const [stepId, isOpen] of open) {
    if (!isOpen) continue;
    gates.push(readGate(runDir, stepId));
  }
  return gates;
}

function readGate(runDir: string, stepId: string): ObservedGate {
  const reviews = readReviewArtifacts(runDir);
  const file = join(runDir, "pending", `${stepId}.request.json`);
  if (!existsSync(file)) {
    return { stepId, prompt: "(request file missing)", ...(reviews.length > 0 ? { reviews } : {}) };
  }
  const request = JSON.parse(readFileSync(file, "utf8")) as {
    kind?: string;
    rendered?: string;
    tripped?: string;
    iteration?: number;
    answerSchema?: unknown;
    context?: { artifacts?: unknown };
  };
  const prompt =
    request.kind === "loop-exhausted"
      ? `loop exhausted (${request.tripped ?? "budget"} at iteration ${request.iteration ?? "?"})`
      : (request.rendered ?? stepId).split("\n")[0] ?? stepId;
  const shape = answerShape(request.answerSchema);
  const rendered = typeof request.rendered === "string" ? clipText(request.rendered, 2000) : undefined;
  const artifacts = readNamedArtifacts(runDir, artifactNames(request.context?.artifacts));
  return {
    stepId,
    prompt,
    ...(rendered ? { rendered } : {}),
    ...(shape ? { answerField: shape.field, choices: shape.choices } : {}),
    ...(artifacts.length > 0 ? { artifacts } : {}),
    ...(reviews.length > 0 ? { reviews } : {}),
  };
}

const REVIEW_STEPS = ["security", "ux", "ui", "code", "standards"] as const;
const ARTIFACT_NAME = /^[A-Za-z0-9._-]+$/;
const SECRET_KEY = /api[_-]?token|password|secret|authorization|credential/i;

/** The launch log stays after the breadcrumb is cleared. Status prints it only for a failed launch. */
function existingLog(kilnDir: string, jobId: string): string | undefined {
  let name: string;
  try {
    name = jobBasename(jobId);
  } catch {
    return undefined;
  }
  const path = join(kilnDir, "logs", `${name}.log`);
  return existsSync(path) ? path : undefined;
}

function artifactNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !ARTIFACT_NAME.test(entry) || names.includes(entry)) continue;
    names.push(entry);
  }
  return names;
}

function readNamedArtifacts(runDir: string, names: string[]): ObservedArtifact[] {
  const found: ObservedArtifact[] = [];
  for (const name of names) {
    const file = join(runDir, "artifacts", `${name}.json`);
    if (!existsSync(file)) continue;
    found.push(readArtifactSummary(file, name));
  }
  return found;
}

function readReviewArtifacts(runDir: string): ObservedArtifact[] {
  const dir = join(runDir, "artifacts");
  if (!existsSync(dir)) return [];
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const best = new Map<string, { iter: number; file: string }>();
  for (const file of files) {
    const match = /^(security|ux|ui|code)(?:\.(\d+))?\.json$/.exec(file);
    if (!match?.[1]) continue;
    const iter = match[2] ? Number(match[2]) : 0;
    const previous = best.get(match[1]);
    if (!previous || iter >= previous.iter) best.set(match[1], { iter, file });
  }
  const found: ObservedArtifact[] = [];
  for (const step of REVIEW_STEPS) {
    const picked = best.get(step);
    if (!picked) continue;
    found.push(readArtifactSummary(join(dir, picked.file), step));
  }
  return found;
}

function readArtifactSummary(file: string, name: string): ObservedArtifact {
  if (!existsSync(file)) return { name, summary: "(missing artifact)" };
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return { name, summary: summarizeArtifact(name, parsed) };
  } catch {
    return { name, summary: "(unreadable artifact)" };
  }
}

function summarizeArtifact(name: string, value: unknown): string {
  const clean = redactSecrets(value);
  if (name === "input" && isRecord(clean)) {
    const title = clean.title;
    return typeof title === "string" && title.trim() ? `title: ${clipText(title, 120)}` : "(no title)";
  }
  if (isRecord(clean)) {
    const head = typeof clean.decision === "string" ? clean.decision : typeof clean.verdict === "string" ? clean.verdict : undefined;
    const detail = typeof clean.reason === "string" ? clean.reason : typeof clean.findings === "string" ? clean.findings : undefined;
    if (head) return clipText(detail ? `${head} — ${detail}` : head, 280);
  }
  try {
    return clipText(JSON.stringify(clean), 280);
  } catch {
    return "(unreadable artifact)";
  }
}

function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = SECRET_KEY.test(key) ? "[redacted]" : redactSecrets(inner);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clipText(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}...`;
}

function answerShape(schema: unknown): { field: string; choices: string[] } | undefined {
  if (typeof schema !== "object" || schema === null || !("properties" in schema)) return undefined;
  const properties = schema.properties;
  if (typeof properties !== "object" || properties === null) return undefined;
  const required =
    "required" in schema && Array.isArray(schema.required)
      ? schema.required.filter((item) => typeof item === "string")
      : [];
  for (const key of required) {
    const prop = (properties as Record<string, unknown>)[key];
    if (typeof prop !== "object" || prop === null || !("enum" in prop) || !Array.isArray(prop.enum)) continue;
    const choices = prop.enum.filter((value): value is string => typeof value === "string");
    if (choices.length > 0) return { field: key, choices };
  }
  return undefined;
}

function breadcrumbPath(kilnDir: string, jobId: string): string {
  return join(kilnDir, "launching", `${jobBasename(jobId)}.json`);
}

function writeBreadcrumb(path: string, body: Omit<Breadcrumb, "path">): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
}

function readBreadcrumbs(kilnDir: string): Breadcrumb[] {
  const root = join(kilnDir, "launching");
  if (!existsSync(root)) return [];
  const found: Breadcrumb[] = [];
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".json")) continue;
    const path = join(root, name);
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Omit<Breadcrumb, "path">>;
      if (!parsed.jobId) continue;
      found.push({
        path,
        jobId: parsed.jobId,
        pid: typeof parsed.pid === "number" ? parsed.pid : 0,
        logPath: typeof parsed.logPath === "string" ? parsed.logPath : "",
      });
    } catch {
      // An unreadable crumb is left for a person. It does not count as a job.
    }
  }
  return found;
}

/** The checkout's git metadata must not show up in `git status` or a later `git add`. */
function ensureCheckoutExcludes(checkout: string): void {
  const gitDir = gitCommonDir(checkout);
  if (!gitDir) return;
  const info = join(gitDir, "info");
  mkdirSync(info, { recursive: true });
  const exclude = join(info, "exclude");
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  const present = new Set(current.split("\n").map((line) => line.trim()));
  const missing = [".runs/", ".yak/"].filter((entry) => !present.has(entry));
  if (missing.length === 0) return;
  const suffix = current.length === 0 || current.endsWith("\n") ? "" : "\n";
  writeFileSync(exclude, `${current}${suffix}${missing.join("\n")}\n`);
}

/** Main git dir, including when `.git` is a file (a linked worktree). */
function gitCommonDir(checkout: string): string | undefined {
  const result = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: checkout,
    encoding: "utf8",
  });
  if (result.status !== 0) return undefined;
  const printed = result.stdout.trim();
  if (!printed) return undefined;
  return isAbsolute(printed) ? printed : join(checkout, printed);
}

/** How long a person's action (stop, revise, retry...) waits for a running tick before it gives up. */
const ACTION_LOCK_WAIT_MS = 15_000;

/** Tick and startup recovery use this: they skip when another tick holds the lock. */
function withTickLock<T>(kilnDir: string, fn: () => T): T {
  return withLock(kilnDir, fn, 0);
}

/** A person's action: a tick is short, so wait for it instead of failing the click. */
function withActionLock<T>(kilnDir: string, fn: () => T): T {
  return withLock(kilnDir, fn, ACTION_LOCK_WAIT_MS);
}

function withLock<T>(kilnDir: string, fn: () => T, waitMs: number): T {
  mkdirSync(kilnDir, { recursive: true });
  const lockPath = join(kilnDir, "tick.lock");
  acquireLock(lockPath, waitMs);
  try {
    return fn();
  } finally {
    releaseLock(lockPath);
  }
}

/**
 * Publish the pid with link(2) so a reader never observes the lock file
 * before its contents are complete. open(O_EXCL) plus a later write leaves
 * a window where the file exists and is empty.
 */
function acquireLock(lockPath: string, waitMs: number): void {
  const deadline = Date.now() + waitMs;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tmp = `${lockPath}.${process.pid}.tmp`;
    writeFileSync(tmp, String(process.pid));
    try {
      linkSync(tmp, lockPath);
      rmSync(tmp, { force: true });
      return;
    } catch (error) {
      rmSync(tmp, { force: true });
      if (!isErrno(error, "EEXIST")) throw error;
      let pid = Number.NaN;
      try {
        pid = Number(readFileSync(lockPath, "utf8").trim());
      } catch {
        continue;
      }
      if (pidAlive(pid)) {
        if (Date.now() < deadline) {
          // ponytail: blocking sleep, the callers are synchronous. Does not use an attempt.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
          attempt -= 1;
          continue;
        }
        throw new Error(`Another kiln tick is running (pid ${pid}).`);
      }
      rmSync(lockPath, { force: true });
    }
  }
  throw new Error(`Could not acquire tick lock ${lockPath}.`);
}

function releaseLock(lockPath: string): void {
  try {
    if (readFileSync(lockPath, "utf8").trim() === String(process.pid)) rmSync(lockPath, { force: true });
  } catch {
    // The lock file is already gone.
  }
}

function pidAlive(pid: number): boolean {
  return isPidAlive(pid);
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
