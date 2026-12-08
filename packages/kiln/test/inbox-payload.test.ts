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

  it("links the pull request only when its address is a safe one", () => {
    const pr = (url: string) => buildInboxView([job("pr", { column: "needs-you", prUrl: url, prNumber: 9 })]).items[0];
    assert.deepEqual(pr("https://github.com/o/r/pull/9")?.pr, { href: "https://github.com/o/r/pull/9", number: 9 });
    assert.equal(pr("javascript:alert(1)")?.pr, undefined);
  });
});
