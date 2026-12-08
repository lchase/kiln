import type { StatsDocument } from "./board-view.js";
import {
  PIPELINE_COLUMNS,
  activityLiveness,
  formatCost,
  formatDuration,
  stepFocus,
  type JobView,
  type PipelineColumn,
  type StepMark,
} from "./job-view.js";
import {
  elapsed,
  doneOutcome,
  inColumn,
  needsYouSentence,
  repoTone,
  safeUrl,
  trackLabel,
  workflowLabel,
  type BoardClock,
} from "./serve-page.js";

/**
 * What the React Pipeline needs, already decided: every sentence and label on a card comes from the same helpers the
 * old server-rendered cards use, so the React side only lays them out.
 */
export interface TrackView {
  segs: { cls: "done" | "failed" | "current" | "upcoming"; label: string }[];
  label: string;
}

export interface CardView {
  jobId: string;
  title: string;
  repo: string;
  repoTone: number;
  workflow: string;
  workflowLabel: string;
  state: string;
  column: PipelineColumn;
  latestEventAt?: string;
  cost?: string;
  track?: TrackView;
  launchFix?: { repo: string; field: string };
  queued?: {
    position?: number;
    held: boolean;
    why: { kind: "waits" | "retry" | "plain" | "none"; text?: string; at?: string };
    blocked?: string;
  };
  running?: {
    step?: { label: string; meta: string };
    fallback?: { text?: string; retryAt?: string };
    liveness: { kind: string; label?: string };
    note?: string;
  };
  needsYou?: { sentence: string; pr: boolean; action: { href: string; label: string; external: boolean } };
  hand?: { reason: string; retry: boolean; review: boolean };
  done?: {
    outcome: { label: string; glyph: string };
    metrics: { cost?: string; runTime?: string; added?: number; removed?: number; files?: number; fixRounds?: number };
  };
}

export interface PipelineView {
  cards: CardView[];
  repos: string[];
  workflows: string[];
  counts: { running: number; needsYou: number; hand: number };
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

function running(job: JobView, clock: BoardClock): NonNullable<CardView["running"]> {
  const index = job.steps.findIndex((step) => step.status === "running");
  const step = job.steps[index];
  const live = activityLiveness({
    column: job.column,
    ...(job.stallActivityAt ? { lastActivityAt: job.stallActivityAt } : {}),
    ...(clock.now !== undefined ? { now: clock.now } : {}),
    stallTimeoutMs: clock.stallTimeoutMs,
  });
  const liveness = { kind: live.liveness, ...(live.label ? { label: live.label } : {}) };
  const note = job.latestNote ? { note: job.latestNote } : {};
  if (!step) {
    const fallback = job.scheduledRetry && job.nextRetryAt ? { retryAt: job.nextRetryAt } : { text: job.reason };
    return { fallback, liveness, ...note };
  }
  const phase = [...job.phases].reverse().find((item) => item.id === step.id && item.startedAt);
  const ran = phase?.startedAt ? elapsed(phase.startedAt, clock) : "";
  return { step: { label: step.label, meta: `step ${index + 1} of ${job.steps.length}${ran ? `, ${ran}` : ""}` }, liveness, ...note };
}

function needsYou(job: JobView): NonNullable<CardView["needsYou"]> {
  const url = job.state === "in-review" && job.prUrl ? safeUrl(job.prUrl) : undefined;
  const action = url
    ? { href: url, label: job.prNumber ? `Open PR #${job.prNumber}` : "Open PR", external: true }
    : { href: `/jobs/${encodeURIComponent(job.jobId)}`, label: "Review", external: false };
  return { sentence: needsYouSentence(job), pr: Boolean(job.prNumber), action };
}

function done(job: JobView): NonNullable<CardView["done"]> {
  const m = job.doneMetrics;
  const cost = formatCost(m?.costUsd ?? job.costUsd);
  return {
    outcome: doneOutcome(job),
    metrics: {
      ...(cost ? { cost } : {}),
      ...(m?.runMs !== undefined ? { runTime: formatDuration(m.runMs) } : {}),
      ...(m?.added !== undefined && m.removed !== undefined ? { added: m.added, removed: m.removed } : {}),
      ...(m?.files !== undefined ? { files: m.files } : {}),
      ...(m?.fixRounds !== undefined && m.fixRounds > 0 ? { fixRounds: m.fixRounds } : {}),
    },
  };
}

function card(job: JobView, clock: BoardClock, titles: ReadonlyMap<string, string>): CardView {
  const cost = formatCost(job.costUsd);
  const base: CardView = {
    jobId: job.jobId,
    title: job.title,
    repo: job.repo,
    repoTone: repoTone(job.repo),
    workflow: job.workflow,
    workflowLabel: workflowLabel(job.workflow),
    state: job.state,
    column: job.column,
    ...(job.latestEventAt ? { latestEventAt: job.latestEventAt } : {}),
    ...(cost ? { cost } : {}),
    ...(job.launchBlock?.fix ? { launchFix: { repo: job.launchBlock.fix.repo, field: job.launchBlock.fix.field } } : {}),
  };
  switch (job.column) {
    case "queued":
      return { ...base, queued: queued(job, titles) };
    case "running": {
      const t = track(job, "running");
      return { ...base, ...(t ? { track: t } : {}), running: running(job, clock) };
    }
    case "needs-you": {
      const t = track(job, "needs-you");
      return { ...base, ...(t ? { track: t } : {}), needsYou: needsYou(job) };
    }
    case "needs-hand": {
      const t = track(job, "needs-hand");
      return { ...base, ...(t ? { track: t } : {}), hand: { reason: job.reason, retry: job.retry, review: Boolean(job.reviewPostError) } };
    }
    case "done":
      return { ...base, done: done(job) };
  }
}

export function buildPipelineView(jobs: readonly JobView[], clock: BoardClock, stats: StatsDocument): PipelineView {
  const titles = new Map(jobs.map((job) => [job.jobId, job.title]));
  const cards = PIPELINE_COLUMNS.flatMap((column) => inColumn(jobs, column).map((job) => card(job, clock, titles)));
  const count = (column: PipelineColumn) => cards.filter((item) => item.column === column).length;
  return {
    cards,
    repos: [...new Set(jobs.map((job) => job.repo))].sort((a, b) => a.localeCompare(b)),
    workflows: [...new Set(jobs.map((job) => job.workflow))].sort((a, b) => a.localeCompare(b)),
    counts: { running: count("running"), needsYou: count("needs-you"), hand: count("needs-hand") },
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
