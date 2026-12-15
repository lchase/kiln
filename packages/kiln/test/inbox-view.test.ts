import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildInbox, inboxCounts, inboxKindOf, parseInboxKind, stuckRecommendation } from "../src/inbox-view.js";
import { openAsks, type FeedbackRound } from "../src/feedback.js";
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
    assert.deepEqual(items.find((item) => item.kind === "decide")?.recommendation, { verdict: "Decide", why: "Approve: tests pass." });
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
    assert.equal(stuckRecommendation(stuckJob({ failureClass: "transient" }))?.verdict, "Retry");
    assert.match(stuckRecommendation(stuckJob({ failureClass: "budget" }))?.verdict ?? "", /cap/);
    assert.match(stuckRecommendation(stuckJob({ failureClass: "deterministic" }))?.why ?? "", /same way/);
    assert.equal(stuckRecommendation(stuckJob({})), undefined);
    assert.equal(stuckRecommendation(job("s", { hand: true, failureClass: "transient" })), undefined, "no retry offered, so no advice to retry");
  });

  it("knows the pull request stops", () => {
    assert.match(stuckRecommendation(stuckJob({ feedbackReason: "pr-conflict" }))?.why ?? "", /merges the base/);
    assert.match(stuckRecommendation(stuckJob({ feedbackReason: "feedback-exhausted" }))?.why ?? "", /retry for more rounds/);
  });
});

describe("a decide row's recommendation", () => {
  const gate = job("g", { inbox: true, ask: "Ship it?" });
  const approver = (decision: string) => ({ approver: { decision, reason: "## Verdict\nEvery criterion has proof." } });

  it("is the approver's decision and reason when the run has one", () => {
    const [item] = buildInbox([gate], () => approver("APPROVE"));
    assert.deepEqual(item?.recommendation, { verdict: "Approve", why: "Every criterion has proof." });
  });

  it("does not tell the operator to approve what the approver escalated", () => {
    const [item] = buildInbox([gate], () => approver("ESCALATE"));
    assert.equal(item?.recommendation?.verdict, "The agent is stuck and needs your call");
  });
});

describe("a pull request with a review thread Kiln left for a person", () => {
  const thread = (threadId: string, status: "fixed" | "needs-you"): FeedbackRound["items"][number] => ({
    kind: "thread",
    source: `thread:${threadId}:c1`,
    summary: "src/A.java:12\n\nreviewer: please change this",
    threadId,
    disposition: status === "fixed" ? { status, sha: "abc1234" } : { status, reason: "Needs a schema change." },
  });
  const round = (n: number, items: FeedbackRound["items"]): FeedbackRound =>
    ({ round: n, headSha: "a".repeat(40), trigger: "review", items, outcome: "pushed", at: "2026-10-26T01:00:00.000Z" }) as FeedbackRound;

  it("lists the thread a pushed round left open, with where and why", () => {
    const asks = openAsks([round(1, [thread("T1", "fixed"), thread("T2", "needs-you")])]);
    assert.deepEqual(asks, [{ threadId: "T2", where: "src/A.java:12", reason: "Needs a schema change." }]);
  });

  it("drops it once a later round took the thread up", () => {
    assert.deepEqual(openAsks([round(1, [thread("T2", "needs-you")]), round(2, [thread("T2", "fixed")])]), []);
  });

  it("shows as Answer instead of Merge", () => {
    const open = job("pr", { column: "needs-you", prUrl: "https://example.com/pull/4", openAsks: [{ threadId: "T1", reason: "Decide." }] });
    assert.equal(inboxKindOf(open), "answer");
    assert.equal(inboxKindOf(job("pr2", { column: "needs-you" })), "merge");
  });
});
