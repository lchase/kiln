import { buildInbox, inboxCounts, type InboxKind } from "./inbox-view.js";
import type { JobView } from "./job-view.js";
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
  recommendation?: string;
  unblocks: number;
  since?: string;
  pr?: { href: string; number?: number };
  /** Decide: the approver's verdicts, the ask and deliverable, and which gate buttons apply. */
  decision?: { verdicts: { label: string; verdict: string }[]; html: string; approve: boolean; reject: boolean; revise: boolean };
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

export function buildInboxView(jobs: readonly JobView[]): InboxView {
  const all = buildInbox(jobs);
  const items = all.map((item): InboxRowView => {
    const job = item.job;
    const href = job.prUrl ? safeUrl(job.prUrl) : undefined;
    return {
      jobId: job.jobId,
      title: job.title,
      repo: job.repo,
      workflow: job.workflow,
      kind: item.kind,
      reason: job.reason,
      unblocks: item.unblocks,
      ...(item.recommendation ? { recommendation: item.recommendation } : {}),
      ...(job.since ? { since: job.since } : {}),
      ...(href ? { pr: { href, ...(job.prNumber !== undefined ? { number: job.prNumber } : {}) } } : {}),
      ...(item.kind === "decide" ? { decision: decisionOf(job) } : {}),
      ...(item.kind === "stuck" ? { failure: failureOf(job) } : {}),
    };
  });
  return { items, counts: inboxCounts(all) };
}
