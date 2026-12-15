import { buildInbox, inboxCounts, isEscalated, type InboxExtras, type InboxItem, type InboxKind, type Recommendation } from "./inbox-view.js";
import { formatCost, formatDuration, type JobView } from "./job-view.js";
import { VERDICT_STEPS, decisionBody, phaseDetailHtml, safeUrl } from "./view-helpers.js";

/**
 * What the React Inbox needs, already decided. The ask, the deliverable and a failed step's detail are markdown the
 * server renders (and escapes) with the same helpers the job page uses, so they travel as `html` strings.
 */
export interface InboxRowView {
  jobId: string;
  title: string;
  repo: string;
  workflow: string;
  kind: InboxKind;
  reason: string;
  recommendation?: Recommendation;
  /** One line: repo, workflow, run time, cost and diff size. A part Kiln cannot read is left out. */
  meta: string;
  /** What to look at before deciding. A fact with no data is left out. */
  facts: { label: string; value: string }[];
  /** The jobs that wait on this one. */
  waitingOn: { jobId: string; title: string }[];
  unblocks: number;
  since?: string;
  pr?: { href: string; number?: number };
  /** Decide: the approver's verdicts, the ask and deliverable, and which gate buttons apply. */
  decision?: { verdicts: { label: string; verdict: string }[]; html: string; approve: boolean; reject: boolean; revise: boolean; escalated?: boolean };
  /** Answer: the review threads Kiln left for you, each with Fix, Won't fix and Later. */
  asks?: { threadId: string; where?: string; reason: string; url?: string }[];
  /** Stuck: where it failed, and whether Retry applies. */
  failure?: { tag: string; step?: string; detailHtml: string; retry: boolean };
}

export interface InboxView {
  items: InboxRowView[];
  counts: Record<InboxKind | "all", number>;
}

export function decisionOf(job: JobView): NonNullable<InboxRowView["decision"]> {
  const verdicts = VERDICT_STEPS.flatMap((id) => {
    const phase = job.phases.find((item) => item.id === id && item.verdict);
    return phase?.verdict ? [{ label: phase.label, verdict: phase.verdict }] : [];
  });
  return { verdicts, html: decisionBody(job), approve: job.canApprove, reject: job.canReject, revise: job.canRevise };
}

export function failureOf(job: JobView): NonNullable<InboxRowView["failure"]> {
  const failed = [...job.phases].reverse().find((phase) => phase.status === "failed");
  return {
    tag: [job.failureClass, job.fingerprint].filter(Boolean).join(" · "),
    ...(failed ? { step: failed.label } : {}),
    detailHtml: failed?.detail ? phaseDetailHtml(failed.detail) : "",
    retry: job.retry,
  };
}

function metaOf(job: JobView, extras: InboxExtras): string {
  const diff = extras.diff;
  const parts = [
    job.repo,
    job.workflow,
    extras.runMs !== undefined ? `${formatDuration(extras.runMs)} run` : undefined,
    formatCost(job.costUsd),
    diff ? `+${diff.added} \u2212${diff.removed} in ${diff.files} ${diff.files === 1 ? "file" : "files"}` : undefined,
  ];
  return parts.filter(Boolean).join(" \u00b7 ");
}

function factsOf(item: InboxItem, waitingOn: { title: string }[]): { label: string; value: string }[] {
  const { job, kind, extras } = item;
  const facts: (readonly [string, string | undefined])[] = [];
  const evidence = extras.evidence ? `${extras.evidence.proven} of ${extras.evidence.total} claims proven` : undefined;
  const waiting = waitingOn.length ? waitingOn.map((dep) => `\u201c${dep.title}\u201d`).join(", ") : undefined;
  if (kind === "decide") {
    const reviews = decisionOf(job).verdicts.filter((v) => v.label !== "Approver" && v.label !== "Merged review");
    facts.push(
      ["Approver", extras.approver?.decision],
      ["Reviews", reviews.length ? reviews.map((v) => `${v.label} ${v.verdict}`).join(" \u00b7 ") : undefined],
      ["Evidence", evidence],
      ["Waiting on this", waiting],
    );
  } else if (kind === "merge") {
    facts.push(
      ["Fix rounds", job.prNumber !== undefined && job.feedback.length > 0 ? String(job.feedback.length) : undefined],
      ["Evidence", evidence],
      ["Waiting on this", waiting],
    );
  } else if (kind === "answer") {
    facts.push(
      ["Thread", job.openAsks?.[0] ? [job.openAsks[0].where, job.openAsks[0].reason].filter(Boolean).join(": ") : job.reason],
      ["Pull request", job.prNumber !== undefined ? `#${job.prNumber}` : undefined],
      ["Evidence", evidence],
      ["Waiting on this", waiting],
    );
  } else {
    const failure = failureOf(job);
    facts.push(
      ["Failed step", failure.step],
      ["Pattern", failure.tag || undefined],
      ["Attempts", job.maxAttempts > 0 ? `${job.attemptCount} of ${job.maxAttempts}` : undefined],
      ["Spent", formatCost(job.costUsd)],
      ["Waiting on this", waiting],
    );
  }
  return facts.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

export function buildInboxView(jobs: readonly JobView[], extrasOf?: (job: JobView) => InboxExtras): InboxView {
  const all = buildInbox(jobs, extrasOf);
  const titles = new Map(jobs.map((job) => [job.jobId, job.title]));
  const items = all.map((item): InboxRowView => {
    const job = item.job;
    const href = job.prUrl ? safeUrl(job.prUrl) : undefined;
    const waitingOn = (job.dependents ?? []).map((jobId) => ({ jobId, title: titles.get(jobId) ?? jobId }));
    return {
      jobId: job.jobId,
      title: job.title,
      repo: job.repo,
      workflow: job.workflow,
      kind: item.kind,
      reason: job.reason,
      meta: metaOf(job, item.extras),
      facts: factsOf(item, waitingOn),
      waitingOn,
      unblocks: item.unblocks,
      ...(item.recommendation ? { recommendation: item.recommendation } : {}),
      ...(job.since ? { since: job.since } : {}),
      ...(href ? { pr: { href, ...(job.prNumber !== undefined ? { number: job.prNumber } : {}) } } : {}),
      ...(item.kind === "decide" ? { decision: { ...decisionOf(job), ...(isEscalated(item.extras.approver) ? { escalated: true } : {}) } } : {}),
      ...(item.kind === "stuck" ? { failure: failureOf(job) } : {}),
      ...(item.kind === "answer" && job.openAsks?.length ? { asks: job.openAsks } : {}),
    };
  });
  return { items, counts: inboxCounts(all) };
}
