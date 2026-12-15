import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildInboxView } from "../src/inbox-payload.js";
import type { JobView } from "../src/job-view.js";

function job(id: string, extra: Partial<JobView> = {}): JobView {
  return {
    jobId: id,
    title: `Job ${id}`,
    repo: "web",
    workflow: "feature",
    state: "running",
    column: "running",
    reason: "Waiting",
    inbox: false,
    hand: false,
    retry: false,
    phases: [],
    notes: [],
    canApprove: false,
    canReject: false,
    canRevise: false,
    feedback: [],
    since: "2026-10-26T01:00:00.000Z",
    ...extra,
  } as unknown as JobView;
}

describe("the Inbox payload", () => {
  it("carries the gate buttons, the verdicts and the escaped ask for a decision", () => {
    const gate = job("gate", {
      inbox: true,
      column: "needs-you",
      ask: "Approve <b>this</b>?",
      canApprove: true,
      canReject: true,
      canRevise: false,
      phases: [{ id: "approver", label: "Approver", status: "done", verdict: "Approve: tests pass." }] as never,
    });
    const view = buildInboxView([gate, job("idle")]);
    assert.equal(view.items.length, 1);
    const row = view.items[0];
    assert.equal(row?.kind, "decide");
    assert.deepEqual(row?.decision?.verdicts, [{ label: "Approver", verdict: "Approve: tests pass." }]);
    assert.deepEqual([row?.decision?.approve, row?.decision?.reject, row?.decision?.revise], [true, true, false]);
    assert.doesNotMatch(row?.decision?.html ?? "", /<b>this<\/b>/);
    assert.equal(row?.failure, undefined);
    assert.deepEqual(view.counts, { all: 1, decide: 1, merge: 0, answer: 0, stuck: 0 });
  });

  it("flags an escalated gate, recommends reading it, and drops the stray Reason heading from the ask", () => {
    const gate = job("esc", { inbox: true, column: "needs-you", ask: "Approve it? Agent decision: ESCALATE. ## Reason", canApprove: true, canReject: true, canRevise: true });
    const view = buildInboxView([gate], () => ({ approver: { decision: "ESCALATE", reason: "Blocked: pick option 1 or 2." } }));
    const row = view.items[0];
    assert.equal(row?.decision?.escalated, true);
    assert.equal(row?.recommendation?.verdict, "The agent is stuck and needs your call");
    assert.doesNotMatch(row?.decision?.html ?? "", /## Reason|Reason<\/h/);
    const plain = buildInboxView([gate], () => ({ approver: { decision: "APPROVE", reason: "ok" } })).items[0];
    assert.equal(plain?.decision?.escalated, undefined);
  });

  it("names the failed step and whether Retry applies for a stuck job", () => {
    const stuck = job("stuck", {
      hand: true,
      column: "needs-hand",
      retry: true,
      failureClass: "transient",
      fingerprint: "abc123",
      phases: [{ id: "build", label: "Build", status: "failed", detail: "Timed out" }] as never,
    });
    const failure = buildInboxView([stuck]).items[0]?.failure;
    assert.deepEqual(failure, { tag: "transient · abc123", step: "Build", detailHtml: "<p>Timed out</p>", retry: true });
  });

  it("builds the meta line and the facts for a decision, leaving out what it cannot read", () => {
    const gate = job("gate", {
      inbox: true,
      column: "needs-you",
      costUsd: 1.84,
      dependents: ["next", "gone"],
      unblocks: 2,
      phases: [
        { id: "approver", label: "Approver", status: "done", verdict: "Approve" },
        { id: "security", label: "Security", status: "done", verdict: "PASS" },
        { id: "ux", label: "UX", status: "done", verdict: "1 note" },
      ] as never,
    });
    const next = job("next", { title: "Scheduled report emails" });
    const row = buildInboxView([gate, next], () => ({
      approver: { decision: "APPROVE", reason: "Matches the spec." },
      evidence: { proven: 4, total: 4 },
      diff: { added: 184, removed: 22, files: 7 },
      runMs: 14 * 60_000,
    })).items.find((item) => item.jobId === "gate");
    assert.equal(row?.meta, "web \u00b7 feature \u00b7 14m run \u00b7 $1.84 \u00b7 +184 \u221222 in 7 files");
    assert.deepEqual(row?.facts, [
      { label: "Approver", value: "APPROVE" },
      { label: "Reviews", value: "Security PASS \u00b7 UX 1 note" },
      { label: "Evidence", value: "4 of 4 claims proven" },
      { label: "Waiting on this", value: "\u201cScheduled report emails\u201d, \u201cgone\u201d" },
    ]);
    assert.deepEqual(row?.waitingOn, [{ jobId: "next", title: "Scheduled report emails" }, { jobId: "gone", title: "gone" }]);
    const bare = buildInboxView([job("bare", { inbox: true, costUsd: null })]).items[0];
    assert.equal(bare?.meta, "web \u00b7 feature");
    assert.deepEqual(bare?.facts, []);
  });

  it("gives a stuck job its failed step, pattern, attempts and spend", () => {
    const stuck = job("stuck", {
      hand: true,
      column: "needs-hand",
      failureClass: "deterministic",
      fingerprint: "abc123",
      attemptCount: 3,
      maxAttempts: 3,
      costUsd: 2.1,
      phases: [{ id: "verify", label: "Verify", status: "failed" }] as never,
    });
    assert.deepEqual(buildInboxView([stuck]).items[0]?.facts, [
      { label: "Failed step", value: "Verify" },
      { label: "Pattern", value: "deterministic \u00b7 abc123" },
      { label: "Attempts", value: "3 of 3" },
      { label: "Spent", value: "$2.10" },
    ]);
  });

  it("links the pull request only when its address is a safe one", () => {
    const pr = (url: string) => buildInboxView([job("pr", { column: "needs-you", prUrl: url, prNumber: 9 })]).items[0];
    assert.deepEqual(pr("https://github.com/o/r/pull/9")?.pr, { href: "https://github.com/o/r/pull/9", number: 9 });
    assert.equal(pr("javascript:alert(1)")?.pr, undefined);
  });
});
