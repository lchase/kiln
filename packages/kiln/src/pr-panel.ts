import {
  checkOutcome,
  isIgnoredAuthor,
  type CheckOutcome,
  type PullRequestFeedback,
  type PullRequestFeedbackSource,
} from "./feedback.js";

/** One pull request read, as the job page shows it. Built from what the tick already read. */
export interface PullRequestPanel {
  /** Epoch ms of the tick that read it. */
  readAt: number;
  headSha: string;
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  reviewDecision?: string;
  /** Failing first, then pending, then passed and skipped. */
  checks: { name: string; outcome: CheckOutcome; conclusion: string | null; url?: string }[];
  /** A person's review. A bot's review is only counted. */
  reviews: { author: string; state: string; url?: string }[];
  comments: {
    human: number;
    /** Kiln and `[bot]` logins: what Kiln itself does not act on. */
    bot: number;
    /** Human threads still open, which a fix round would answer. */
    unresolved: { author: string; where?: string; url?: string }[];
  };
}

const ORDER: Record<CheckOutcome, number> = { failing: 0, pending: 1, passed: 2, skipped: 3 };

export function pullRequestPanel(
  snapshot: PullRequestFeedback,
  readAt: number,
  reviewBots: readonly string[] = [],
): PullRequestPanel {
  const checks = snapshot.checks
    .map((check) => ({
      name: check.name,
      outcome: checkOutcome(check),
      conclusion: check.conclusion,
      ...(check.url ? { url: check.url } : {}),
    }))
    .sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome]);
  const humanComments = snapshot.comments.filter(
    (comment) => !isIgnoredAuthor(comment.author, reviewBots, comment.isBot),
  );
  return {
    readAt,
    headSha: snapshot.headSha,
    ...(snapshot.mergeable ? { mergeable: snapshot.mergeable } : {}),
    ...(snapshot.reviewDecision ? { reviewDecision: snapshot.reviewDecision } : {}),
    checks,
    reviews: snapshot.reviews
      .filter((review) => !isIgnoredAuthor(review.author, reviewBots, review.isBot))
      .map((review) => ({ author: review.author, state: review.state, ...(review.url ? { url: review.url } : {}) })),
    comments: {
      human: humanComments.length,
      bot: snapshot.comments.length - humanComments.length,
      unresolved: humanComments
        .filter((comment) => !comment.resolved)
        .map((comment) => {
          const where = comment.path ? (typeof comment.line === "number" ? `${comment.path}:${comment.line}` : comment.path) : "";
          return { author: comment.author, ...(where ? { where } : {}), ...(comment.url ? { url: comment.url } : {}) };
        }),
    },
  };
}

/** One tick's read of a pull request, and when. */
export interface PullRequestSnapshotEntry {
  at: number;
  snapshot: PullRequestFeedback;
}

/** Keyed by checkout and pull request number, like the pull request view cache. */
export type PullRequestSnapshotCache = Map<string, PullRequestSnapshotEntry>;

export function snapshotKey(checkout: string, prNumber: number): string {
  return `${checkout}\0${prNumber}`;
}

/**
 * Keep what the tick reads, so the job page can show it without another `gh`
 * call per request. The tick runs in a child process and sends this back.
 */
export function recordingFeedback(
  source: PullRequestFeedbackSource,
  cache: PullRequestSnapshotCache,
  now: () => number = Date.now,
): PullRequestFeedbackSource {
  return {
    read(checkout, prNumber) {
      const snapshot = source.read(checkout, prNumber);
      cache.set(snapshotKey(checkout, prNumber), { at: now(), snapshot });
      return snapshot;
    },
  };
}
