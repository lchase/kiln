import type { JobView } from "./job-view.js";

/**
 * What the Inbox shows: every job that is waiting on a person, ranked by how many jobs it holds up.
 * `decide` is an open gate, `merge` a pull request waiting for the operator, `answer` a pull request with a
 * review thread only the operator can answer, `stuck` anything else that needs a hand.
 */
export const INBOX_KINDS = ["decide", "merge", "answer", "stuck"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

export interface InboxItem {
  job: JobView;
  kind: InboxKind;
  /** Jobs that wait on this one. */
  unblocks: number;
  /** One line on what to do. Absent when Kiln has nothing useful to add. */
  recommendation?: string;
}

export function inboxKindOf(job: JobView): InboxKind | undefined {
  if (job.inbox) return "decide";
  if (job.hand) return job.feedbackReason === "feedback-needs-you" ? "answer" : "stuck";
  if (job.column === "needs-you") return "merge";
  return undefined;
}

/**
 * A rule for what to do with a stuck job, since nothing else produces one. It reads only what the board already
 * knows, and says nothing rather than guess.
 */
export function stuckRecommendation(job: JobView): string | undefined {
  if (job.launchBlock) return "Fix the repo setting named above. The job launches on the next tick.";
  if (job.feedbackReason === "pr-conflict") return "Retry: Kiln merges the base into the branch and runs the tests.";
  if (job.feedbackReason === "feedback-exhausted") return "Read the last round, then retry for more rounds or take the pull request by hand.";
  if (!job.retry) return undefined;
  if (job.failureClass === "transient") return "Retry. The failure looks transient.";
  if (job.failureClass === "budget") return "Raise the cap or wait for the daily limit to reset, then retry.";
  if (job.failureClass === "deterministic") return "Read the failure first. Retrying the same run will fail the same way.";
  return undefined;
}

function recommendationOf(job: JobView, kind: InboxKind): string | undefined {
  if (kind === "decide") return job.ask?.split("\n")[0]?.trim() || undefined;
  if (kind === "merge") return job.prUrl ? "Review the pull request and merge it, or leave a comment for a fix round." : undefined;
  if (kind === "answer") return "Answer the thread on the pull request. Kiln carries on once it is resolved.";
  return stuckRecommendation(job);
}

/** Ranked: most jobs unblocked first, then the longest wait, then the title. */
export function buildInbox(jobs: readonly JobView[]): InboxItem[] {
  const items: InboxItem[] = [];
  for (const job of jobs) {
    const kind = inboxKindOf(job);
    if (!kind) continue;
    const recommendation = recommendationOf(job, kind);
    items.push({ job, kind, unblocks: job.unblocks ?? 0, ...(recommendation ? { recommendation } : {}) });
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
