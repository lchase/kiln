import { previewOf } from "./artifacts.js";
import type { JobView } from "./job-view.js";

/**
 * What the Inbox shows: every job that is waiting on a person, ranked by how many jobs it holds up.
 * `decide` is an open gate, `merge` a pull request waiting for the operator, `answer` a pull request with a
 * review thread only the operator can answer, `stuck` anything else that needs a hand.
 */
export const INBOX_KINDS = ["decide", "merge", "answer", "stuck"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** What Kiln recommends doing: a short verdict and the reason for it. */
export interface Recommendation {
  verdict: string;
  why: string;
}

/**
 * What a row shows that the board does not carry: read from the job's run folder and branch by the caller.
 * Every part is set only when it could be read, so a missing source leaves a fact out instead of a zero.
 */
export interface InboxExtras {
  approver?: { decision: string; reason: string };
  evidence?: { proven: number; total: number };
  diff?: { added: number; removed: number; files: number };
  runMs?: number;
}

export interface InboxItem {
  job: JobView;
  kind: InboxKind;
  /** Jobs that wait on this one. */
  unblocks: number;
  /** What to do. Absent when Kiln has nothing useful to add. */
  recommendation?: Recommendation;
  extras: InboxExtras;
}

export function inboxKindOf(job: JobView): InboxKind | undefined {
  if (job.inbox) return "decide";
  if (job.hand) return job.feedbackReason === "feedback-needs-you" ? "answer" : "stuck";
  if (job.column === "needs-you") return job.openAsks?.length ? "answer" : "merge";
  return undefined;
}

/**
 * A rule for what to do with a stuck job, since nothing else produces one. It reads only what the board already
 * knows, and says nothing rather than guess.
 */
export function stuckRecommendation(job: JobView): Recommendation | undefined {
  if (job.launchBlock) return { verdict: "Fix the repo setting", why: "Named above. The job launches on the next tick." };
  if (job.feedbackReason === "pr-conflict") return { verdict: "Retry", why: "Kiln merges the base into the branch and runs the tests." };
  if (job.feedbackReason === "feedback-exhausted") {
    return { verdict: "Read the last round", why: "Then retry for more rounds or take the pull request by hand." };
  }
  if (!job.retry) return undefined;
  if (job.failureClass === "transient") return { verdict: "Retry", why: "The failure looks transient." };
  if (job.failureClass === "budget") return { verdict: "Raise the cap or wait", why: "Retry once the daily limit resets." };
  if (job.failureClass === "deterministic") {
    return { verdict: "Read the failure first", why: "Retrying the same run will fail the same way." };
  }
  return undefined;
}

/** The approver gave up and handed the choice to a person, rather than approving or rejecting. */
export function isEscalated(approver: { decision: string } | undefined): boolean {
  return !!approver && /ESCALATE/i.test(approver.decision);
}

function decideRecommendation(job: JobView, extras: InboxExtras): Recommendation | undefined {
  const approver = extras.approver;
  if (approver) {
    if (isEscalated(approver)) return { verdict: "The agent is stuck and needs your call", why: previewOf(approver.reason) };
    const approve = /APPROVE/i.test(approver.decision);
    return { verdict: approve ? "Approve" : "Read it before you decide", why: previewOf(approver.reason) };
  }
  const first = job.ask?.split("\n")[0]?.trim();
  return first ? { verdict: "Decide", why: first } : undefined;
}

function recommendationOf(job: JobView, kind: InboxKind, extras: InboxExtras): Recommendation | undefined {
  if (kind === "decide") return decideRecommendation(job, extras);
  if (kind === "merge") {
    return job.prUrl
      ? { verdict: "Merge on GitHub", why: "Kiln does not merge. Review the pull request, or leave a comment for a fix round." }
      : undefined;
  }
  if (kind === "answer") {
    if (job.openAsks?.length) {
      return { verdict: "Answer the thread", why: "Choose Fix, Won't fix or Later for each thread below. Then merge on GitHub." };
    }
    return { verdict: "Answer the thread", why: "Kiln carries on once it is resolved." };
  }
  return stuckRecommendation(job);
}

/** Ranked: most jobs unblocked first, then the longest wait, then the title. */
export function buildInbox(jobs: readonly JobView[], extrasOf: (job: JobView) => InboxExtras = () => ({})): InboxItem[] {
  const items: InboxItem[] = [];
  for (const job of jobs) {
    const kind = inboxKindOf(job);
    if (!kind) continue;
    const extras = extrasOf(job);
    const recommendation = recommendationOf(job, kind, extras);
    items.push({ job, kind, unblocks: job.unblocks ?? 0, extras, ...(recommendation ? { recommendation } : {}) });
  }
  const waited = (item: InboxItem): number => {
    const at = Date.parse(item.job.since ?? "");
    return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
  };
  return items.sort(
    (left, right) => right.unblocks - left.unblocks || waited(left) - waited(right) || left.job.title.localeCompare(right.job.title),
  );
}

export function inboxCounts(items: readonly InboxItem[]): Record<InboxKind | "all", number> {
  const counts: Record<InboxKind | "all", number> = { all: items.length, decide: 0, merge: 0, answer: 0, stuck: 0 };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

export function parseInboxKind(value: string | null | undefined): InboxKind | undefined {
  return INBOX_KINDS.find((kind) => kind === value);
}
