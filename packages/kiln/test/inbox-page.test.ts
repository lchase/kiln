import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderApp } from "../src/serve-page.js";
import type { JobView } from "../src/job-view.js";

function page(jobs: JobView[], extra: { inboxJob?: string } = {}): string {
  const board = { inbox: [], hand: [], history: [], repos: [{ repo: "web", jobs }], inboxCount: 0, handCount: 0 };
  const attention = { needsYouCount: 0, revision: "r", needsYou: [], inFlight: [], doneRecently: [] };
  return renderApp({
    css: "",
    section: "inbox",
    board: board as never,
    attention: attention as never,
    page: { csrf: "t", repos: [], workflows: [] } as never,
    ...extra,
  });
}

function waiting(id: string, prUrl: string): JobView {
  return {
    jobId: id,
    title: `Job ${id}`,
    repo: "web",
    workflow: "feature",
    state: "in-review",
    column: "needs-you",
    reason: "Pull request open",
    prUrl,
    prNumber: 9,
    phases: [],
    inbox: false,
    hand: false,
  } as unknown as JobView;
}

describe("the Inbox page", () => {
  it("links the pull request only when its address is a safe one", () => {
    const safe = page([waiting("a", "https://github.com/o/r/pull/9")]);
    assert.match(safe, /<a href="https:\/\/github\.com\/o\/r\/pull\/9">Open the pull request #9<\/a>/);
    const unsafe = page([waiting("b", "javascript:alert(1)")]);
    assert.doesNotMatch(unsafe, /javascript:/);
    assert.doesNotMatch(unsafe, /Open the pull request/);
  });

  it("says so when nothing is waiting", () => {
    assert.match(page([]), /Nothing is waiting on you\./);
  });
});
