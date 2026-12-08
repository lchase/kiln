import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobDetail } from "../src/board-view.js";
import { buildJobPageView } from "../src/job-page-view.js";
import type { PullRequestFeedback } from "../src/feedback.js";
import { pullRequestPanel, recordingFeedback, snapshotKey, type PullRequestSnapshotCache } from "../src/pr-panel.js";
import type { StatusJobView } from "../src/report.js";

/** Synthetic pull request: the shape of a red Jenkins build, a bot comment, and no human reviewer. */
const HEAD = "dd51077c01965a2fdc676bda4a7804a656259f44";

function snapshot(overrides: Partial<PullRequestFeedback> = {}): PullRequestFeedback {
  return {
    operatorLogin: "operator",
    headSha: HEAD,
    mergeable: "MERGEABLE",
    reviewDecision: "REVIEW_REQUIRED",
    checks: [
      { name: "lint", status: "completed", conclusion: "success" },
      { name: "snyk-sast", status: "completed", conclusion: "skipped" },
      { name: "ci/pr-merge", status: "completed", conclusion: "error", url: "https://ci.example.com/job/PR-1/1" },
      { name: "integration", status: "in_progress", conclusion: null },
    ],
    reviews: [],
    comments: [
      { id: "c1", author: "github-actions[bot]", body: "scan results", submittedAt: "2026-12-02T01:00:00.000Z", resolved: false },
    ],
    ...overrides,
  };
}

describe("pullRequestPanel", () => {
  it("puts failing checks first, then pending, and counts a Jenkins ERROR as failing", () => {
    const panel = pullRequestPanel(snapshot(), 1000);
    assert.deepEqual(
      panel.checks.map((check) => `${check.outcome}:${check.name}`),
      ["failing:ci/pr-merge", "pending:integration", "passed:lint", "skipped:snyk-sast"],
    );
    assert.equal(panel.checks[0]?.url, "https://ci.example.com/job/PR-1/1");
    assert.equal(panel.reviewDecision, "REVIEW_REQUIRED");
  });

  it("splits comments and reviews into people and bots, and lists only open human threads", () => {
    const panel = pullRequestPanel(
      snapshot({
        reviews: [
          { id: "r1", author: "reviewer", state: "CHANGES_REQUESTED", body: "no", submittedAt: "2026-12-02T02:00:00.000Z" },
          { id: "r2", author: "dependabot[bot]", state: "COMMENTED", body: "", submittedAt: "2026-12-02T02:00:00.000Z" },
        ],
        comments: [
          { id: "c1", author: "github-actions[bot]", body: "scan", submittedAt: "2026-12-02T01:00:00.000Z", resolved: false },
          { id: "c2", author: "reviewer", body: "rename", path: "src/a.ts", line: 4, submittedAt: "2026-12-02T02:00:00.000Z", resolved: false },
          { id: "c3", author: "reviewer", body: "done", path: "src/b.ts", line: 9, submittedAt: "2026-12-02T02:00:00.000Z", resolved: true },
        ],
      }),
      1000,
    );
    assert.deepEqual(panel.reviews, [{ author: "reviewer", state: "CHANGES_REQUESTED" }]);
    assert.equal(panel.comments.human, 2);
    assert.equal(panel.comments.bot, 1);
    assert.deepEqual(panel.comments.unresolved, [{ author: "reviewer", where: "src/a.ts:4" }]);
  });
});

describe("recordingFeedback", () => {
  it("keeps what each read returned, keyed by checkout and pull request number", () => {
    const cache: PullRequestSnapshotCache = new Map();
    const source = { read: () => snapshot() };
    const read = recordingFeedback(source, cache, () => 42).read("/repo", 7);
    assert.equal(read.headSha, HEAD);
    assert.deepEqual(cache.get(snapshotKey("/repo", 7)), { at: 42, snapshot: read });
  });
});

function job(overrides: Partial<StatusJobView> = {}): StatusJobView {
  return {
    jobId: "SAMPLE-1",
    title: "Sample",
    repo: "web",
    workflow: "feature",
    state: "in-review",
    dependsOn: [],
    stack: false,
    launchFailed: false,
    attemptCount: 1,
    maxAttempts: 5,
    prPending: false,
    prClosedUnmerged: false,
    noReadableApproval: false,
    gates: [],
    canApprove: false,
    canReject: false,
    canRevise: false,
    steps: [],
    prNumber: 3100,
    prUrl: "https://github.com/example/web/pull/3100",
    ...overrides,
  };
}

function render(status: StatusJobView, pullRequest?: ReturnType<typeof pullRequestPanel>) {
  const detail = jobDetail({ job: status, events: [], maxFixRounds: 2, ...(pullRequest ? { pullRequest } : {}) });
  return buildJobPageView(detail, { running: false, cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: 15 * 60 * 1000, now: Date.parse("2026-12-02T03:00:00.000Z") }).body.side.pr;
}

describe("pull request card on the job page", () => {
  it("gives head, merge state, review decision, failing check with its link, tally, and bot versus human comments", () => {
    const card = render(job(), pullRequestPanel(snapshot(), Date.parse("2026-12-02T02:58:00.000Z")));
    assert.ok(card);
    assert.equal(card.number, 3100);
    assert.equal(card.href, "https://github.com/example/web/pull/3100");
    const rows = Object.fromEntries(card.rows.map((row) => [row.label, row.value]));
    assert.deepEqual(rows, { Head: "dd51077", Merge: "Mergeable", Review: "Review required" });
    assert.deepEqual(card.checks, [
      { name: "ci/pr-merge", href: "https://ci.example.com/job/PR-1/1", outcome: "failing", conclusion: "error" },
      { name: "integration", outcome: "pending" },
    ]);
    assert.equal(card.tally, "1 passed · 1 skipped");
    assert.deepEqual([card.comments.human, card.comments.bot, card.comments.open], [0, 1, []]);
    assert.equal(card.checks.some((check) => check.name === "lint"), false);
  });

  it("leaves the card out when no tick has read the pull request", () => {
    assert.equal(render(job()), undefined);
  });

  it("keeps names as plain text for the page to escape, and drops a non-http link", () => {
    const card = render(
      job(),
      pullRequestPanel(snapshot({ checks: [{ name: "<img src=x>", status: "completed", conclusion: "failure", url: "javascript:alert(1)" }] }), 0),
    );
    assert.deepEqual(card?.checks, [{ name: "<img src=x>", outcome: "failing", conclusion: "failure" }]);
  });
});
