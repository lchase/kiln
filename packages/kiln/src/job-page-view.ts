import type { ActivityFeed } from "./activity.js";
import { EMPTY_ARTIFACTS, type ArtifactSet } from "./artifacts.js";
import type { JobDetail } from "./board-view.js";
import { buildJobBodyView, type JobBodyView } from "./job-body-view.js";
import { decisionOf, failureOf, type InboxRowView } from "./inbox-payload.js";
import { activityLiveness, formatCost, startedPhaseIds, stateTone, stepFocus, type JobView } from "./job-view.js";
import { chain, stepProgress, type ChainGroup } from "./pipeline-view.js";
import { commandText, currentStepLabel, safeUrl, showReason, stateWord, type BoardClock } from "./view-helpers.js";
import { renderMarkdown } from "./markdown.js";

/**
 * What each button on the job page needs to know. The server decides; the page only offers what is true. Approve,
 * Reject and Revise belong to the decision card when there is one, and Retry to the failure card.
 */
export interface JobActions {
  approve: boolean;
  reject: boolean;
  revise: boolean;
  retry: boolean;
  release: boolean;
  next: boolean;
  hold: boolean;
  stop: boolean;
  remove: boolean;
}

/** The "Now" card on a running job: which step, how it is going, and the last command. */
export interface NowView {
  step?: string;
  liveness: { kind: string; label?: string };
  lastActivityAt?: string;
  note?: string;
  command?: string;
  /** Where the running step sits in the workflow, and how long it has run. */
  progress?: { index: number; total: number; elapsed?: string };
}

/** The details card: where the job runs, how the run is going, and the ids worth copying. */
export interface JobFacts {
  repo: string;
  workflow: string;
  since?: string;
  attempt?: { n: number; max: number };
  cost?: string;
  costPartial: boolean;
  /** The job's agent steps run in the sandbox. */
  sandboxed?: boolean;
  pr?: { href: string; number?: number };
  branch?: string;
}

export function buildJobFacts(job: JobView): JobFacts {
  const cost = formatCost(job.costUsd);
  const prHref = job.prUrl ? safeUrl(job.prUrl) : undefined;
  return {
    repo: job.repo,
    workflow: job.workflow,
    ...(job.since ? { since: job.since } : {}),
    ...(job.attemptCount > 0 ? { attempt: { n: job.attemptCount, max: job.maxAttempts } } : {}),
    ...(cost ? { cost } : {}),
    costPartial: Boolean(cost && job.costPartial),
    ...(job.sandboxed ? { sandboxed: true } : {}),
    ...(prHref ? { pr: { href: prHref, ...(job.prNumber ? { number: job.prNumber } : {}) } } : {}),
    ...(job.branch ? { branch: job.branch } : {}),
  };
}

/**
 * The top half of the job page, as JSON: header, details card, actions, progress, and the one middle card (a decision,
 * what went wrong, or what is happening now). The ask and the card bodies are markdown the server renders and escapes.
 */
export interface JobPageView {
  jobId: string;
  title: string;
  state: string;
  stateWord: string;
  tone: string;
  held: boolean;
  facts: JobFacts;
  /** The job's latest event time. The page stores it as "seen" so the next visit can count what changed. */
  latest?: string;
  askHtml?: string;
  reason?: string;
  launchFix?: { repo: string; field: string };
  actions: JobActions;
  progress?: { groups: ChainGroup[]; outcome?: string };
  decision?: NonNullable<InboxRowView["decision"]>;
  failure?: NonNullable<InboxRowView["failure"]> & { reason: string };
  now?: NowView;
  /** The steps, result, diff, event history and side rail. */
  body: JobBodyView;
}

export function buildJobPageView(
  detail: JobDetail,
  feed: ActivityFeed,
  plan: readonly (readonly string[])[] | undefined,
  clock: BoardClock,
  artifacts: ArtifactSet = EMPTY_ARTIFACTS,
): JobPageView {
  const job = detail.job;
  const deciding = job.column === "needs-you" && job.inbox;
  const failing = !deciding && (job.column === "needs-hand" || job.retry);
  const nowing = !deciding && !failing && job.column === "running";
  const focus = stepFocus(job);
  const queueable = job.queuePosition !== undefined;
  const groups = chain(job, plan, startedPhaseIds(job, feed));
  // The Now card names the running step, and the failure card carries the reason.
  const reason = !failing && !nowing && showReason(job) && focus?.kind !== "outcome" ? job.reason : undefined;
  const at = job.lastActivityAt ?? job.stallActivityAt;
  const live = activityLiveness({
    column: job.column,
    ...(at ? { lastActivityAt: at } : {}),
    ...(clock.now !== undefined ? { now: clock.now } : {}),
    stallTimeoutMs: clock.stallTimeoutMs,
  });
  const phase = feed.phase ?? job.phases.find((item) => item.status === "running")?.id;
  const command = commandText([...feed.events].reverse().find((event) => event.kind === "command" && (!phase || event.phase === phase)));
  const step = currentStepLabel(job);
  const where = stepProgress(job, clock);
  const now: NowView = {
    ...(step ? { step } : {}),
    liveness: { kind: live.liveness, ...(live.label ? { label: live.label } : {}) },
    ...(job.lastActivityAt ? { lastActivityAt: job.lastActivityAt } : {}),
    ...(job.latestNote ? { note: job.latestNote } : {}),
    ...(command ? { command } : {}),
    ...(where ? { progress: { index: where.index, total: where.total, ...(where.elapsed ? { elapsed: where.elapsed } : {}) } } : {}),
  };
  const fix = job.launchBlock?.fix;
  return {
    jobId: job.jobId,
    title: job.title,
    state: job.state,
    stateWord: stateWord(job.state),
    tone: stateTone(job.state),
    held: job.held,
    facts: buildJobFacts(job),
    ...(job.latestEventAt ? { latest: job.latestEventAt } : {}),
    ...(!deciding && job.ask ? { askHtml: renderMarkdown(job.ask) } : {}),
    ...(reason ? { reason } : {}),
    ...(fix ? { launchFix: { repo: fix.repo, field: fix.field } } : {}),
    actions: {
      approve: job.canApprove,
      reject: job.canReject,
      revise: job.canRevise,
      retry: job.retry,
      release: queueable && job.held,
      next: queueable && !job.held,
      hold: queueable && !job.held,
      stop: job.canStop,
      remove: job.canRemove,
    },
    ...(groups ? { progress: { groups, ...(focus?.kind === "outcome" ? { outcome: focus.label } : {}) } } : {}),
    ...(deciding ? { decision: decisionOf(job) } : {}),
    ...(failing ? { failure: { ...failureOf(job), reason: job.reason } } : {}),
    ...(nowing ? { now } : {}),
    body: buildJobBodyView(detail, feed, artifacts, clock),
  };
}
