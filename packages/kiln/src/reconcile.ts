import type { LaunchBlock } from "./events.js";
import type { FeedbackPlan, FeedbackRound } from "./feedback.js";
import { INVESTIGATION_WORKFLOW } from "./findings.js";
import { REVIEW_WORKFLOW } from "./workflow.js";
import type { JobSource, JobState } from "./schemas.js";

/**
 * Why an attempt failed. Written under `<kilnDir>/attempts`, not on the job.
 * `auth-failed` is not an automatic retry: the job stays in Needs human.
 */
export const FAILURE_REASONS = ["stalled", "orphaned", "crashed", "failed", "auth-failed"] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/**
 * One tick's decisions. Pure: the same observation always yields the same
 * actions.
 *
 * Observe reads job files and yak journals, decide chooses, apply performs.
 * A suspended or still-running job keeps its slot. At most one job is
 * launched per tick, and only when in-flight work is below maxConcurrent.
 * A job that already has a run is not launched again, except a due retry of
 * a transient failure recorded in the attempt ledger. A rejected gate, an
 * ok run with no readable approval, and a cancelled run are not retried.
 * A dead run, a failed run, and a launch that exited before a journal do
 * not take a slot. `deliver=local` unblocks after-merged dependents on `done`
 * (run finished ok, gate decision approve). `deliver=pr` unblocks them when
 * that landed run's pull request has merged. An investigation unblocks them
 * when its gate says approve: that job is `done` and is not delivered.
 * A stacked job unblocks when its one upstream has landed, including while
 * that pull request is `in-review`.
 */

export type RunStatus = "alive" | "suspended" | "ok" | "failed" | "dead";

/** A short, secret-redacted reading of one yak artifact. */
export interface ObservedArtifact {
  name: string;
  summary: string;
}

export interface ObservedGate {
  stepId: string;
  /** First line of the gate prompt. */
  prompt: string;
  /** Full gate text yak wrote on the request, when it differs from the first line. */
  rendered?: string;
  /** Artifacts named on the gate request (`context.artifacts`). */
  artifacts?: ObservedArtifact[];
  /** Latest security, ux, ui, and code artifacts in the run. */
  reviews?: ObservedArtifact[];
  /** Required answer field, when the request schema names one. */
  answerField?: string;
  /** Enum values for that field, so status can print each variant. */
  choices?: string[];
}

export interface ObservedRun {
  runId: string;
  checkout: string;
  status: RunStatus;
  gates: ObservedGate[];
  /**
   * Set when `artifacts/approval.json` has a decision. On a finished ok run
   * this is the gate result. On a still-alive run it means the gate was
   * answered and the run has not finished.
   */
  gateDecision?: "approve" | "reject";
  /** From the run's input artifact, so a resume command can set KILN_TASK_TITLE. */
  title?: string;
  /** `run.started` `at`, when the journal recorded one. */
  startedAt?: string;
  /** `run.finished` `at`, when the journal recorded one. */
  finishedAt?: string;
  /**
   * Leaf step ids in workflow order, from the run's `workflow.json`.
   * The loop container is omitted; its body steps are the strip.
   */
  stepPlan?: string[];
  /** Yak `step.started`, `step.completed`, and `step.failed` events, in order. */
  stepEvents?: { t: "step.started" | "step.completed" | "step.failed"; stepId: string; detail?: string }[];
  /** Latest `run.resumed` pid, else `run.started`. */
  pid?: number;
  /**
   * Latest journal event time (`at`), else the journal file mtime.
   * Observe folds in the kiln log mtime before stall detection.
   */
  activityMs?: number;
  /** `run.finished` reason. `cancelled` is not an automatic retry. */
  finishedReason?: string;
  /**
   * Detail of an unresolved `step.failed` whose reason is `sandbox-error`.
   * That run is not an automatic retry.
   */
  sandboxError?: string;
  /** Tokens and dollars from yak `budget.consumed`. Null when the journal reported none. */
  cost?: { tokens: number | null; usd: number | null };
}

export interface ObservedJob {
  jobId: string;
  repo: string;
  workflow: string;
  title: string;
  dependsOn: string[];
  /** Absolute path of the job spec. Status does not print it; the local UI links to it. */
  specPath?: string;
  /** Set from the job file. Status prints it. Decide ignores it. */
  source?: JobSource;
  /** Repo delivery mode. Omitted means `local`, which keeps land = `done`. */
  deliver?: "local" | "pr";
  /** Job file `stack`. Omitted means after-merged. */
  stack?: boolean;
  /**
   * Pull request Kiln opened for this run. `merged` comes from `gh pr view`
   * (`state` or `mergedAt`), not from git ancestry.
   */
  delivery?: {
    branch?: string;
    prNumber?: number;
    prUrl?: string;
    merged: boolean;
    prState?: "OPEN" | "MERGED" | "CLOSED";
    /** Last failure to push or open the pull request. Retried on the next tick. */
    error?: string;
    /** `gh pr view` failed. The job stays `in-review` when a number is known. */
    viewError?: string;
  };
  /**
   * Absolute path of `<kilnDir>/findings/<jobId>.md` once that file exists.
   * Set for an investigation so a status UI can link the approved findings.
   * Omitted until the file has been written.
   */
  findingsPath?: string;
  /**
   * Set when posting an approved review draft failed and a later
   * `review.posted` has not cleared it. The job stays on the gate.
   */
  reviewPostError?: string;
  /** URL from `review.posted` for this pull request head. */
  reviewUrl?: string;
  /** A launching breadcrumb exists, its child pid is alive, and no journal is visible yet. */
  launching: boolean;
  /**
   * The child pid is dead and no journal was written.
   * A crash retry can launch again once `nextRetryAt` is due.
   */
  launchFailed: boolean;
  /** Fetch or base selection failed. Status shows it. The next tick retries. */
  launchError?: string;
  /**
   * Newest `launch.blocked` event a `launch.cleared` has not retired.
   * A config precondition. It does not change derived state and does not
   * spend an attempt. Status copies it only while the job is still queued.
   */
  launchBlock?: LaunchBlock;
  /** Pid from the launching breadcrumb, when that file exists. */
  launchPid?: number;
  /** Breadcrumb and log activity for a launch that has not journalled yet. */
  launchActivityMs?: number;
  logPath?: string;
  /** Job file `createdAt`. Status does not print it. The console uses it as elapsed time before a run starts. */
  createdAt?: string;
  /** Last lines of the launch log. The console shows this; status does not. */
  logTail?: string;
  /**
   * `git diff --stat` for a suspended feature run, or the build artifact
   * summary when the worktree has no diff. The console shows it on a gate.
   */
  diffSummary?: string;
  /** Leaf steps from the packaged workflow, used when the job has no run yet. */
  stepPlan?: string[];
  run?: ObservedRun;
  /** Failures recorded for this job. `0` when there is no attempt ledger. */
  attemptCount?: number;
  lastFailureReason?: FailureReason;
  /** ISO time of the next automatic launch. Omitted once attempts are exhausted. */
  nextRetryAt?: string;
  /** `attemptCount` has reached the attempt cap and no newer run is in flight. */
  retriesExhausted?: boolean;
  /**
   * Fingerprint breaker or attempt cap. Needs human, and not an automatic retry.
   * A later manual retry clears it. Attempt cap also sets `retriesExhausted`.
   */
  stopReason?: "fingerprint" | "attempt-cap";
  /** The selected run is already in the attempt ledger. A newer launch may supersede it. */
  runRetired?: boolean;
  /** The attempt ledger could not be parsed. Automatic retry stays off. */
  ledgerError?: string;
  /** Rounds already recorded for the open pull request. */
  feedbackRounds?: FeedbackRound[];
  /** `maxFixRounds` is used. Derived state is needs-human while the pull request is open. */
  feedbackExhausted?: boolean;
  /** Feedback Kiln could not classify. Derived state is needs-human. No fix is launched. */
  feedbackAmbiguous?: boolean;
  /** `<kilnDir>/feedback/<id>.json` could not be parsed. Watching stays off. */
  feedbackLedgerError?: string;
  /** The pull request conflicts with its base. Kiln is fixing it, or the rounds ran out. */
  prConflict?: { base: string; files: string[] };
  /**
   * A fix round is open. The selected `run` is that fix, or absent when the
   * journal has not appeared yet. The original landed run is not `run`.
   */
  fixInProgress?: boolean;
  /** The fix run finished ok and Kiln still has to publish it onto the pull request branch. */
  fixAwaitingPublish?: boolean;
  /** Set by tick after it reads GitHub. `readStatus` leaves this unset. */
  feedbackPlan?: FeedbackPlan;
  /** Agent steps for this job run inside yak's Docker sandbox. */
  sandboxed?: boolean;
  /** The job file has `cancelledAt`. The job stays cancelled whatever its run did. */
  cancelled?: boolean;
  /** Attempt cap that applies to this job (repo override or global). */
  attemptCap?: number;
  /** `kiln hold` without a later `kiln release`. Never launched or retried; takes no slot. */
  held?: boolean;
  /** Log index of the latest `kiln next`. Bigger goes first. */
  prioritizedIndex?: number;
  /** The job file could not be used. Decide skips it. */
  error?: string;
}

export interface Observation {
  maxConcurrent: number;
  /** Configured attempt budget. The console prints `attempt N/M`. */
  maxAttempts: number;
  /** createdAt order, then id. decide() launches the first queued job. */
  jobs: ObservedJob[];
  /** Breadcrumbs whose journal has since appeared. Apply deletes the files. */
  breadcrumbsToClear: { path: string }[];
  /** `kiln pause`. New runs do not start. In-flight runs are left alone. */
  paused?: boolean;
  /** Today's recorded dollars have reached `dailyDollarCap`. */
  spendBlocked?: boolean;
  /** Why a queued or waiting job is not starting. */
  holdDetail?: string;
}

export type Action =
  | { type: "clear-breadcrumb"; path: string }
  | { type: "launch"; jobId: string; repo: string }
  | { type: "retry"; jobId: string; repo: string }
  | { type: "deliver"; jobId: string; repo: string }
  | { type: "record-findings"; jobId: string }
  | { type: "start-fix"; jobId: string; repo: string }
  | { type: "mark-feedback"; jobId: string; reason: "feedback-exhausted" | "feedback-ambiguous" | "pr-conflict" };

export function inFlightCount(observation: Observation): number {
  return observation.jobs.filter((job) => inFlight(job, observation)).length;
}

function inFlight(job: ObservedJob, observation: Observation): boolean {
  if (job.error || job.feedbackExhausted || job.feedbackAmbiguous) return false;
  // A cap or fingerprint stop is waiting on a person. It does not hold a slot.
  if (job.retriesExhausted || job.stopReason) return false;
  const state = jobState(job, observation);
  return state === "running" || state === "needs-human" || state === "approved";
}

/**
 * The only job-state transition. First match wins.
 *
 * | when | state |
 * | cancelled (`kiln cancel`, any non-terminal job) | cancelled |
 * | fix awaiting publish | in-review |
 * | launching, and the selected run is absent, retired, or a fix | running |
 * | feedback exhausted or ambiguous, landed, pull request merged | done |
 * | feedback exhausted or ambiguous, landed, pull request closed | failed |
 * | feedback exhausted or ambiguous, landed, pull request still open | needs-human |
 * | selected run not retired | that run: landed, rejected, failed, dead, needs-human, approved, running |
 * | retired run that landed | done, in-review, or failed from the pull request |
 * | retired run whose gate rejected | rejected |
 * | retired suspended run | needs-human |
 * | attempt cap or fingerprint breaker | needs-human |
 * | retired, failed, or dead run | failed |
 * | launching breadcrumb | running |
 * | dependencies unmet | blocked |
 * | launch error | failed |
 * | otherwise | queued |
 *
 * A launch block (missing repo test command, and the same kind of config
 * precondition) leaves the job `queued`. It is not a failure.
 *
 * `deliver=local`: `done` is a finished run whose gate says approve.
 * `deliver=pr`: that landed run is `in-review` while the pull request is open
 * (and in the gap before tick opens it) and `done` only once it has merged.
 * `approved` is the approve decision while the run is still alive. It holds
 * a slot and does not unblock dependents. An ok run with no readable
 * decision is `failed`, so a missing artifact cannot unblock the next job.
 * An investigation is `done` on approve and never `in-review`.
 * A cap or fingerprint stop is `needs-human` and does not hold a slot.
 */
export function jobState(job: ObservedJob, observation: Observation): JobState {
  // Cancel only stamps a job that is not done or rejected, so this rule cannot hide a finished job.
  if (job.cancelled) return "cancelled";
  if (job.fixAwaitingPublish) return "in-review";
  if (job.launching && (!job.run || job.runRetired || job.fixInProgress)) return "running";
  if ((job.feedbackExhausted || job.feedbackAmbiguous) && isLanded(job) && !job.fixInProgress) {
    if (job.delivery?.merged || job.delivery?.prState === "MERGED") return "done";
    if (job.delivery?.prState === "CLOSED") return "failed";
    return "needs-human";
  }
  if (job.run && !job.runRetired) return activeRunState(job);
  if (job.run && isLanded(job)) return landedState(job);
  if (job.run?.status === "ok" && job.run.gateDecision === "reject") return "rejected";
  if (job.run?.status === "suspended") return "needs-human";
  if ((job.retriesExhausted || job.stopReason) && !job.launching) return "needs-human";
  if (job.runRetired || job.run?.status === "failed" || job.run?.status === "dead") return "failed";
  if (job.launching) return "running";
  if (!dependenciesMet(job, observation)) return "blocked";
  if (job.launchError || job.launchFailed) return "failed";
  return "queued";
}

/** State of the current run, before the attempt ledger retires it. */
function activeRunState(job: ObservedJob): JobState {
  if (!job.run) return "queued";
  if (isLanded(job)) return landedState(job);
  if (job.run.status === "ok" && job.run.gateDecision === "reject") return "rejected";
  if (job.run.status === "ok") return "failed";
  if (job.run.status === "failed") return "failed";
  if (job.run.status === "dead") return "dead";
  if (job.run.status === "suspended") return "needs-human";
  if (job.run.gateDecision === "approve") return "approved";
  return "running";
}

/**
 * After-merged (the default) needs every upstream `done`.
 * Stacked needs its one upstream landed (approved and the run finished ok),
 * which is true for `in-review` as well as `done`.
 * A cancelled upstream is never met, stacked or not.
 */
export function dependenciesMet(job: ObservedJob, observation: Observation): boolean {
  return unmetDependency(job, observation) === undefined;
}

/** First dependency that is not met, in `dependsOn` order. */
export function unmetDependency(job: ObservedJob, observation: Observation): string | undefined {
  return job.dependsOn.find((dep) => {
    const upstream = observation.jobs.find((candidate) => candidate.jobId === dep);
    if (!upstream || upstream.cancelled) return true;
    return !(job.stack ? isLanded(upstream) : isDone(upstream));
  });
}

/** Run finished ok and the gate says approve. The branch `yak/<run-id>` has landed. */
export function isLanded(job: ObservedJob): boolean {
  return job.run?.status === "ok" && job.run.gateDecision === "approve";
}

/**
 * `deliver=local`: landed. `deliver=pr`: landed and the pull request has merged.
 * An investigation is done once the gate says approve. There is no pull request.
 */
function noPullRequest(workflow: string): boolean {
  return workflow === INVESTIGATION_WORKFLOW || workflow === REVIEW_WORKFLOW;
}

export function isDone(job: ObservedJob): boolean {
  if (!isLanded(job)) return false;
  if (noPullRequest(job.workflow)) return true;
  if ((job.deliver ?? "local") !== "pr") return true;
  return job.delivery?.merged === true || job.delivery?.prState === "MERGED";
}

function landedState(job: ObservedJob): JobState {
  if (noPullRequest(job.workflow)) return "done";
  if ((job.deliver ?? "local") !== "pr") return "done";
  const delivery = job.delivery;
  if (delivery?.merged || delivery?.prState === "MERGED") return "done";
  if (delivery?.prState === "CLOSED") return "failed";
  if (delivery?.prNumber) return "in-review";
  if (delivery?.error) return "failed";
  return "in-review";
}

function needsDelivery(job: ObservedJob): boolean {
  if (job.error || job.cancelled) return false;
  if (noPullRequest(job.workflow)) return false;
  if ((job.deliver ?? "local") !== "pr") return false;
  if (!isLanded(job)) return false;
  if (job.delivery?.merged || job.delivery?.prState === "MERGED") return false;
  if (job.delivery?.prState === "CLOSED") return false;
  if (job.delivery?.prNumber) return false;
  return true;
}

export function canLaunch(job: ObservedJob, observation: Observation): boolean {
  return !job.held && launchable(job, observation);
}

/** `canLaunch` apart from a hold. */
function launchable(job: ObservedJob, observation: Observation): boolean {
  if (job.cancelled || job.error || job.run || job.launching || job.launchFailed || job.fixInProgress) return false;
  return dependenciesMet(job, observation);
}

/** An in-review job with new pull request feedback and room under `maxFixRounds`. */
function canStartFix(job: ObservedJob): boolean {
  if (job.cancelled || job.error || job.launching || job.fixInProgress || job.fixAwaitingPublish) return false;
  return job.feedbackPlan?.action === "fix";
}

/** A recorded transient failure whose backoff has elapsed. One retry per tick, ahead of a new job. */
export function canRetry(job: ObservedJob, observation: Observation, now: Date): boolean {
  return !job.held && retryPending(job) && retryDue(job, now) && dependenciesMet(job, observation);
}

/** A recorded automatic retry, whatever the time, the dependencies, or a hold. */
function retryPending(job: ObservedJob): boolean {
  if (job.cancelled || job.error || job.launching || job.retriesExhausted || job.stopReason || job.ledgerError) return false;
  if (job.run && !job.runRetired) return false;
  // A job with a pull request is answered by fix rounds. Launching its workflow again opens a second pull request.
  if (job.delivery?.prNumber !== undefined || job.feedbackRounds?.length) return false;
  if (!job.nextRetryAt) return false;
  if (job.run?.gateDecision === "reject" || isLanded(job)) return false;
  return job.run?.status !== "suspended";
}

function retryDue(job: ObservedJob, now: Date): boolean {
  const due = Date.parse(job.nextRetryAt ?? "");
  return Number.isFinite(due) && due <= now.getTime();
}

/** One job that has not started, and why it sits where it does. */
export interface QueueEntry {
  job: ObservedJob;
  reason: string;
}

interface QueueGroups {
  /** (a) Retries whose backoff has passed. `decide` takes the first one. */
  due: ObservedJob[];
  /** (b) Launchable jobs, healthy ahead of a launch error. `decide` launches the first one. */
  ready: ObservedJob[];
  /** (c) Blocked jobs and retries that are not due yet. */
  waiting: ObservedJob[];
  /** (d) Held jobs. */
  held: ObservedJob[];
}

/**
 * Every job that has not started, in the order Kiln will launch them. `decide`,
 * `kiln queue`, status, and the board all read this, so they cannot disagree.
 * Within each group a job moved to the front (`kiln next`) goes first, the most
 * recent move first, then observation order (`createdAt`, then id).
 */
export function launchOrder(observation: Observation, now = new Date()): QueueEntry[] {
  const groups = queueGroups(observation, now);
  return [...groups.due, ...groups.ready, ...groups.waiting, ...groups.held].map((job) => ({
    job,
    reason: queueReason(job, observation, now),
  }));
}

function queueGroups(observation: Observation, now: Date): QueueGroups {
  const groups: QueueGroups = { due: [], ready: [], waiting: [], held: [] };
  const withError: ObservedJob[] = [];
  for (const job of observation.jobs) {
    if (job.error || job.cancelled) continue;
    const pending = retryPending(job);
    const fresh = !pending && launchable(job, observation);
    if (!pending && !fresh) {
      const state = jobState(job, observation);
      if (state !== "queued" && state !== "blocked") continue;
    }
    if (job.held) groups.held.push(job);
    else if (pending && retryDue(job, now) && dependenciesMet(job, observation)) groups.due.push(job);
    else if (fresh && !job.launchError) groups.ready.push(job);
    else if (fresh) withError.push(job);
    else groups.waiting.push(job);
  }
  return {
    due: byPriority(groups.due),
    ready: [...byPriority(groups.ready), ...byPriority(withError)],
    waiting: byPriority(groups.waiting),
    held: byPriority(groups.held),
  };
}

/** Moved-to-front jobs first, newest move first. The rest keep their order (sort is stable). */
function byPriority(jobs: ObservedJob[]): ObservedJob[] {
  return [...jobs].sort((left, right) => (right.prioritizedIndex ?? -1) - (left.prioritizedIndex ?? -1));
}

function queueReason(job: ObservedJob, observation: Observation, now: Date): string {
  if (job.held) return "held";
  const unmet = unmetDependency(job, observation);
  if (unmet) return `waits for ${unmet}`;
  if (retryPending(job) && !retryDue(job, now)) return `retries at ${job.nextRetryAt}`;
  if (job.prioritizedIndex !== undefined) return "moved to front";
  return "ready";
}

export function decide(observation: Observation, now = new Date()): Action[] {
  const actions: Action[] = observation.breadcrumbsToClear.map((crumb) => ({
    type: "clear-breadcrumb",
    path: crumb.path,
  }));

  for (const job of observation.jobs) {
    if (job.error || job.workflow !== INVESTIGATION_WORKFLOW) continue;
    if (!isLanded(job) || job.findingsPath) continue;
    actions.push({ type: "record-findings", jobId: job.jobId });
  }

  for (const job of observation.jobs) {
    if (!needsDelivery(job)) continue;
    actions.push({ type: "deliver", jobId: job.jobId, repo: job.repo });
  }

  for (const job of observation.jobs) {
    if (job.feedbackPlan?.action === "exhaust") {
      actions.push({ type: "mark-feedback", jobId: job.jobId, reason: job.feedbackPlan.reason });
    } else if (job.feedbackPlan?.action === "ambiguous") {
      actions.push({ type: "mark-feedback", jobId: job.jobId, reason: "feedback-ambiguous" });
    }
  }

  if (inFlightCount(observation) >= observation.maxConcurrent) return actions;
  // Pause and the daily dollar cap stop new runs. In-flight work is not touched.
  if (observation.paused || observation.spendBlocked) return actions;

  const queue = queueGroups(observation, now);
  const retry = queue.due[0];
  if (retry) {
    actions.push({ type: "retry", jobId: retry.jobId, repo: retry.repo });
    return actions;
  }

  const fix = observation.jobs.find((job) => canStartFix(job));
  if (fix) {
    actions.push({ type: "start-fix", jobId: fix.jobId, repo: fix.repo });
    return actions;
  }

  const picked = queue.ready[0];
  if (picked) actions.push({ type: "launch", jobId: picked.jobId, repo: picked.repo });
  return actions;
}
