import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildInbox, inboxCounts, inboxKindOf, parseInboxKind, stuckRecommendation } from "../src/inbox-view.js";
import type { JobView } from "../src/job-view.js";

function job(id: string, extra: Partial<JobView> = {}): JobView {
  return {
    jobId: id,
    title: `Job ${id}`,
    repo: "web",
    workflow: "feature",
    state: "running",
    column: "running",
    reason: "",
    inbox: false,
    hand: false,
    retry: false,
    since: "2026-10-26T01:00:00.000Z",
    ...extra,
  } as unknown as JobView;
}

describe("the Inbox", () => {
  it("lists only jobs waiting on a person, and says what kind of wait it is", () => {
    const gate = job("gate", { inbox: true, column: "needs-you", ask: "Approve: tests pass.\nMore detail." });
    const pr = job("pr", { column: "needs-you", prUrl: "https://example.com/pull/4" });
    const thread = job("thread", { hand: true, column: "needs-hand", feedbackReason: "feedback-needs-you" });
    const stuck = job("stuck", { hand: true, column: "needs-hand" });
    const items = buildInbox([job("running"), gate, pr, thread, stuck]);
    assert.deepEqual(
      items.map((item) => [item.job.jobId, item.kind]).sort(),
      [["gate", "decide"], ["pr", "merge"], ["stuck", "stuck"], ["thread", "answer"]],
    );
    assert.equal(items.find((item) => item.kind === "decide")?.recommendation, "Approve: tests pass.");
    assert.equal(inboxKindOf(job("running")), undefined);
  });

  it("ranks by how many jobs each one holds up, then by the longest wait", () => {
    const items = buildInbox([
      job("new", { hand: true, since: "2026-10-26T05:00:00.000Z" }),
      job("old", { hand: true, since: "2026-10-26T01:00:00.000Z" }),
      job("blocker", { hand: true, since: "2026-10-26T09:00:00.000Z", unblocks: 3 }),
    ]);
    assert.deepEqual(items.map((item) => item.job.jobId), ["blocker", "old", "new"]);
    assert.equal(items[0]?.unblocks, 3);
  });

  it("counts each kind and the total", () => {
    const items = buildInbox([job("a", { inbox: true }), job("b", { inbox: true }), job("c", { hand: true })]);
    assert.deepEqual(inboxCounts(items), { all: 3, decide: 2, merge: 0, answer: 0, stuck: 1 });
  });

  it("reads a kind from a query value and ignores anything else", () => {
    assert.equal(parseInboxKind("stuck"), "stuck");
    assert.equal(parseInboxKind("nope"), undefined);
    assert.equal(parseInboxKind(null), undefined);
  });
});

describe("what to do with a stuck job", () => {
  const stuckJob = (extra: Partial<JobView>) => job("s", { hand: true, retry: true, ...extra });

  it("follows the failure class, and says nothing when it has nothing to add", () => {
    assert.match(stuckRecommendation(stuckJob({ failureClass: "transient" })) ?? "", /^Retry\./);
    assert.match(stuckRecommendation(stuckJob({ failureClass: "budget" })) ?? "", /cap/);
    assert.match(stuckRecommendation(stuckJob({ failureClass: "deterministic" })) ?? "", /same way/);
    assert.equal(stuckRecommendation(stuckJob({})), undefined);
    assert.equal(stuckRecommendation(job("s", { hand: true, failureClass: "transient" })), undefined, "no retry offered, so no advice to retry");
  });

  it("knows the pull request stops", () => {
    assert.match(stuckRecommendation(stuckJob({ feedbackReason: "pr-conflict" })) ?? "", /merges the base/);
    assert.match(stuckRecommendation(stuckJob({ feedbackReason: "feedback-exhausted" })) ?? "", /retry for more rounds/);
  });
});
