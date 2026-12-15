import type { StatsDocument } from "./board-view.js";
import {
  PIPELINE_COLUMNS,
  isReviewStep,
  activityLiveness,
  formatCost,
  formatDuration,
  stepFocus,
  type JobView,
  type PipelineColumn,
  type StepMark,
} from "./job-view.js";
import { buildInbox, type InboxKind } from "./inbox-view.js";
import { phaseGroups } from "./phase-groups.js";
import { localDay } from "./rails.js";
import {
  elapsed,
  doneOutcome,
  inColumn,
  needsYouSentence,
  pillState,
  repoTone,
  safeUrl,
  trackLabel,
  workflowLabel,
  type BoardClock,
} from "./view-helpers.js";

/**
 * What the React Pipeline needs, already decided: every sentence and label on a card comes from the same helpers the
 * old server-rendered cards use, so the React side only lays them out.
 */
export interface TrackView {
  segs: { cls: "done" | "failed" | "current" | "upcoming"; label: string }[];
  label: string;
}

/** One step in a phase chain: done, failed, current (running), human (waiting on you), or upcoming. */
export interface ChainPill {
  label: string;
  /** The step's page, once the step has started. */
  href?: string;
  state: "done" | "failed" | "current" | "human" | "upcoming";
  title: string;
}

/** The list row's phase chain: a pill per step, steps that run together grouped, and a group not started as one quiet pill. */
export type ChainGroup =
  | { kind: "pill"; pill: ChainPill }
  | { kind: "quiet"; name: string; count: number; title: string }
  | { kind: "parallel"; pills: ChainPill[] };

export interface CardView {
  jobId: string;
  title: string;
  issueKey?: string;
  repo: string;
  repoTone: number;
  workflow: string;
  workflowLabel: string;
  state: string;
  column: PipelineColumn;
  latestEventAt?: string;
  cost?: string;
  /** A finished job Kiln can delete (its folder and branch). */
  canRemove?: boolean;
  track?: TrackView;
  /** The phase chain the List view draws for a job in flight. Absent when the run has no steps yet. */
  chain?: ChainGroup[];
  launchFix?: { repo: string; field: string };
  queued?: {
    position?: number;
    held: boolean;
    why: { kind: "waits" | "retry" | "plain" | "none"; text?: string; at?: string };
    blocked?: string;
  };
  running?: {
    step?: { label: string; meta: string; index: number; total: number; elapsed?: string };
    fallback?: { text?: string; retryAt?: string };
    liveness: { kind: string; label?: string };
    note?: string;
  };
  needsYou?: { sentence: string; pr: boolean; action: { href: string; label: string; external: boolean } };
  hand?: { reason: string; retry: boolean; review: boolean };
  done?: {
    outcome: { label: string; glyph: string };
    /** Finished on the server's current day. The Done lane shows only these unless asked for older ones. */
    today: boolean;
    metrics: { cost?: string; runTime?: string; added?: number; removed?: number; files?: number; fixRounds?: number };
  };
}

/** One thing waiting on a person, as the Inbox ranks it. The Needs you lane shows the first few. */
export interface InboxGlance {
  jobId: string;
  issueKey?: string;
  kind: InboxKind;
  title: string;
  repo: string;
  repoTone: number;
  /** Jobs that wait on this one. */
  unblocks: number;
  /** When the job started, for its age. */
  since?: string;
}

export interface PipelineView {
  cards: CardView[];
  /** Everything the Inbox holds, ranked like the Inbox: decisions, merges, answers and stuck jobs. */
  inbox: { total: number; items: InboxGlance[] };
  repos: string[];
  workflows: string[];
  counts: { running: number; needsYou: number; hand: number; queued: number };
  stats: { spendUsd: number; cap: number | null; runsStarted: number; runsFinished: number; runsFailed: number; interventions: number };
}

function track(job: JobView, mode: "running" | "needs-you" | "needs-hand"): TrackView | undefined {
  if (job.steps.length === 0) return undefined;
  const focus = stepFocus(job);
  const marked: StepMark | undefined = mode === "needs-hand" && focus?.kind === "step" && focus.step.status === "failed" ? focus.step : undefined;
  const segs = job.steps.map((step) => {
    let cls: TrackView["segs"][number]["cls"] = "upcoming";
    if (step === marked) cls = "failed";
    else if (step.status === "done" || step.status === "skipped") cls = "done";
    else if (step.status === "failed") cls = "failed";
    else if (step.status === "running" && mode === "running") cls = "current";
    return { cls, label: step.label };
  });
  return { segs, label: trackLabel(job.steps, mode, marked, focus) };
}

export function chain(job: JobView, plan: readonly (readonly string[])[] | undefined, started?: ReadonlySet<string>): ChainGroup[] | undefined {
  const pill = (node: ReturnType<typeof phaseGroups>[number][number]): ChainPill => ({
    label: node.label,
    ...(started?.has(node.id) ? { href: `/jobs/${encodeURIComponent(job.jobId)}/steps/${encodeURIComponent(node.id)}` } : {}),
    state: pillState(job, node),
    title: node.durationMs !== undefined ? `${node.label}, ${formatDuration(node.durationMs)}` : node.label,
  });
  const groups = phaseGroups(job, plan).map((group): ChainGroup => {
    if (group.length === 1) return { kind: "pill", pill: pill(group[0]!) };
    if (group.every((node) => node.status === "pending")) {
      return { kind: "quiet", name: group.every((node) => isReviewStep(node.id)) ? "Reviews" : "In parallel", count: group.length, title: group.map((node) => node.label).join(", ") };
    }
    return { kind: "parallel", pills: group.map(pill) };
  });
  return groups.length > 0 ? groups : undefined;
}

function queued(job: JobView, titles: ReadonlyMap<string, string>): NonNullable<CardView["queued"]> {
  const base = { ...(job.queuePosition !== undefined ? { position: job.queuePosition } : {}), held: job.held, ...(job.launchBlock ? { blocked: job.reason } : {}) };
  if (job.held) return { ...base, why: { kind: "none" } };
  const reason = job.queueReason ?? "";
  const waits = /^waits for (.+)$/.exec(reason)?.[1] ?? (reason ? undefined : job.dependsOn.find((dep) => dep.state !== "done")?.jobId);
  if (waits) return { ...base, why: { kind: "waits", text: titles.get(waits) ?? waits } };
  const retry = /^retries at (.+)$/.exec(reason)?.[1];
  if (retry) return { ...base, why: { kind: "retry", at: retry } };
  return { ...base, why: { kind: "plain", text: job.queuePosition === 1 ? "Next up" : "Ready" } };
}

/** Where the running step sits in the workflow and how long it has run. Shared by the Pipeline card and the job page. */
export function stepProgress(job: JobView, clock: BoardClock): { label: string; index: number; total: number; elapsed?: string } | undefined {
  const at = job.steps.findIndex((step) => step.status === "running");
  const step = job.steps[at];
  if (!step) return undefined;
  const phase = [...job.phases].reverse().find((item) => item.id === step.id && item.startedAt);
  const ran = phase?.startedAt ? elapsed(phase.startedAt, clock) : "";
  return { label: step.label, index: at + 1, total: job.steps.length, ...(ran ? { elapsed: ran } : {}) };
}

function running(job: JobView, clock: BoardClock): NonNullable<CardView["running"]> {
  const progress = stepProgress(job, clock);
  const live = activityLiveness({
    column: job.column,
    ...(job.stallActivityAt ? { lastActivityAt: job.stallActivityAt } : {}),
    ...(clock.now !== undefined ? { now: clock.now } : {}),
    stallTimeoutMs: clock.stallTimeoutMs,
  });
  const liveness = { kind: live.liveness, ...(live.label ? { label: live.label } : {}) };
  const note = job.latestNote ? { note: job.latestNote } : {};
  if (!progress) {
    const fallback = job.scheduledRetry && job.nextRetryAt ? { retryAt: job.nextRetryAt } : { text: job.reason };
    return { fallback, liveness, ...note };
  }
  const { label, index, total, elapsed: ran } = progress;
  return {
    step: { label, meta: `step ${index} of ${total}${ran ? `, ${ran}` : ""}`, index, total, ...(ran ? { elapsed: ran } : {}) },
    liveness,
    ...note,
  };
}

function needsYou(job: JobView): NonNullable<CardView["needsYou"]> {
  const url = job.state === "in-review" && job.prUrl ? safeUrl(job.prUrl) : undefined;
  const action = url
    ? { href: url, label: job.prNumber ? `Open PR #${job.prNumber}` : "Open PR", external: true }
    : { href: `/jobs/${encodeURIComponent(job.jobId)}`, label: "Review", external: false };
  return { sentence: needsYouSentence(job), pr: Boolean(job.prNumber), action };
}

function done(job: JobView, clock: BoardClock): NonNullable<CardView["done"]> {
  const m = job.doneMetrics;
  const cost = formatCost(m?.costUsd ?? job.costUsd);
  return {
    outcome: doneOutcome(job),
    today: job.latestEventAt !== undefined && localDay(new Date(job.latestEventAt)) === localDay(new Date(clock.now ?? Date.now())),
    metrics: {
      ...(cost ? { cost } : {}),
      ...(m?.runMs !== undefined ? { runTime: formatDuration(m.runMs) } : {}),
      ...(m?.added !== undefined && m.removed !== undefined ? { added: m.added, removed: m.removed } : {}),
      ...(m?.files !== undefined ? { files: m.files } : {}),
      ...(m?.fixRounds !== undefined && m.fixRounds > 0 ? { fixRounds: m.fixRounds } : {}),
    },
  };
}

function card(job: JobView, clock: BoardClock, titles: ReadonlyMap<string, string>, plans: Readonly<Record<string, string[][]>>): CardView {
  const cost = formatCost(job.costUsd);
  const base: CardView = {
    jobId: job.jobId,
    title: job.title,
    ...(job.issueKey ? { issueKey: job.issueKey } : {}),
    repo: job.repo,
    repoTone: repoTone(job.repo),
    workflow: job.workflow,
    workflowLabel: workflowLabel(job.workflow),
    state: job.state,
    column: job.column,
    ...(job.latestEventAt ? { latestEventAt: job.latestEventAt } : {}),
    ...(cost ? { cost } : {}),
    ...(job.canRemove ? { canRemove: true } : {}),
    ...(job.launchBlock?.fix ? { launchFix: { repo: job.launchBlock.fix.repo, field: job.launchBlock.fix.field } } : {}),
  };
  const withChain = (view: CardView): CardView => {
    const steps = chain(job, plans[job.jobId]);
    return steps ? { ...view, chain: steps } : view;
  };
  switch (job.column) {
    case "queued":
      return { ...base, queued: queued(job, titles) };
    case "running": {
      const t = track(job, "running");
      return withChain({ ...base, ...(t ? { track: t } : {}), running: running(job, clock) });
    }
    case "needs-you": {
      const t = track(job, "needs-you");
      return withChain({ ...base, ...(t ? { track: t } : {}), needsYou: needsYou(job) });
    }
    case "needs-hand": {
      const t = track(job, "needs-hand");
      return withChain({ ...base, ...(t ? { track: t } : {}), hand: { reason: job.reason, retry: job.retry, review: Boolean(job.reviewPostError) } });
    }
    case "done":
      return { ...base, done: done(job, clock) };
  }
}

export function buildPipelineView(
  jobs: readonly JobView[],
  clock: BoardClock,
  stats: StatsDocument,
  plans: Readonly<Record<string, string[][]>> = {},
): PipelineView {
  const titles = new Map(jobs.map((job) => [job.jobId, job.title]));
  const cards = PIPELINE_COLUMNS.flatMap((column) => inColumn(jobs, column).map((job) => card(job, clock, titles, plans)));
  const count = (column: PipelineColumn) => cards.filter((item) => item.column === column).length;
  const inbox = buildInbox(jobs).map(
    ({ job, kind, unblocks }): InboxGlance => ({
      jobId: job.jobId,
      ...(job.issueKey ? { issueKey: job.issueKey } : {}),
      kind,
      title: job.title,
      repo: job.repo,
      repoTone: repoTone(job.repo),
      unblocks,
      ...(job.since ? { since: job.since } : {}),
    }),
  );
  return {
    cards,
    inbox: { total: inbox.length, items: inbox },
    repos: [...new Set(jobs.map((job) => job.repo))].sort((a, b) => a.localeCompare(b)),
    workflows: [...new Set(jobs.map((job) => job.workflow))].sort((a, b) => a.localeCompare(b)),
    counts: { running: count("running"), needsYou: count("needs-you"), hand: count("needs-hand"), queued: count("queued") },
    stats: {
      spendUsd: stats.spend.usd,
      cap: stats.spend.cap,
      runsStarted: stats.runs.started,
      runsFinished: stats.runs.finished,
      runsFailed: stats.runs.failed,
      interventions: stats.interventions.total,
    },
  };
}
