import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAttention } from "../src/attention.js";
import { buildBoard, jobDetail } from "../src/board-view.js";
import type { PullRequestFeedback } from "../src/feedback.js";
import { pullRequestPanel, recordingFeedback, snapshotKey, type PullRequestSnapshotCache } from "../src/pr-panel.js";
import type { StatusJobView } from "../src/report.js";
import { renderApp } from "../src/serve-page.js";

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

function render(status: StatusJobView, pullRequest?: ReturnType<typeof pullRequestPanel>): string {
  const detail = jobDetail({ job: status, events: [], maxFixRounds: 2, ...(pullRequest ? { pullRequest } : {}) });
  const html = renderApp({
    css: "",
    section: "job",
    board: buildBoard([status], []),
    attention: buildAttention([status]),
    page: { csrf: "t", repos: [], workflows: ["feature"], now: Date.parse("2026-12-02T03:00:00.000Z") },
    detail,
  });
  return html.slice(html.indexOf('<main class="main detail">'), html.indexOf("</main>"));
}

describe("pull request card on the job page", () => {
  it("shows head, merge state, review decision, failing check with its link, tally, and bot versus human comments", () => {
    const html = render(job(), pullRequestPanel(snapshot(), Date.parse("2026-12-02T02:58:00.000Z")));
    const card = html.slice(html.indexOf('<section class="side-card pr-card"'), html.indexOf("</section>", html.indexOf("pr-card")));
    assert.match(card, /Pull request <a href="https:\/\/github\.com\/example\/web\/pull\/3100">#3100<\/a>/);
    assert.match(card, /<dt>Head<\/dt><dd><span class="mono">dd51077<\/span>/);
    assert.match(card, /Mergeable/);
    assert.match(card, /Review required/);
    assert.match(card, /<a href="https:\/\/ci\.example\.com\/job\/PR-1\/1">ci\/pr-merge<\/a><span class="art-chip bad">error<\/span>/);
    assert.match(card, /integration<span class="art-chip warn">running<\/span>/);
    assert.match(card, /1 passed · 1 skipped/);
    assert.match(card, /Comments: 0 from people, 1 from bots/);
    assert.doesNotMatch(card, /<a [^>]*>lint</);
  });

  it("leaves the card out when no tick has read the pull request", () => {
    assert.doesNotMatch(render(job()), /pr-card/);
  });

  it("escapes names and drops a non-http link", () => {
    const html = render(
      job(),
      pullRequestPanel(
        snapshot({ checks: [{ name: "<img src=x>", status: "completed", conclusion: "failure", url: "javascript:alert(1)" }] }),
        0,
      ),
    );
    assert.doesNotMatch(html, /<img src=x>/);
    assert.doesNotMatch(html, /javascript:/);
    assert.match(html, /&lt;img src=x&gt;/);
  });
});
