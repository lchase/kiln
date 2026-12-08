import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobDetail } from "../src/board-view.js";
import type { KilnEvent } from "../src/events.js";
import { buildJobPageView } from "../src/job-page-view.js";
import type { StatusJobView, StatusState } from "../src/report.js";

const NINE = ["spec", "build", "verify", "security", "ux", "ui", "code", "approver", "land"];
const now = Date.parse("2026-11-20T12:00:00.000Z");

function job(id: string, state: StatusState, extra: Partial<StatusJobView> = {}): StatusJobView {
  return {
    jobId: id,
    title: `Title ${id}`,
    repo: "web",
    workflow: "feature",
    state,
    dependsOn: [],
    stack: false,
    launchFailed: false,
    attemptCount: 0,
    maxAttempts: 3,
    prPending: false,
    prClosedUnmerged: false,
    noReadableApproval: false,
    gates: [],
    canApprove: false,
    canReject: false,
    canRevise: false,
    steps: [],
    ...extra,
  };
}

function steps(current: number, phase: "current" | "failed" = "current"): StatusJobView["steps"] {
  return NINE.map((id, index) => ({ id, phase: index < current ? "done" : index === current ? phase : "pending" }));
}

const started = (jobId: string, step: string): KilnEvent =>
  ({ id: `e-${step}`, ts: "2026-11-20T11:00:00.000Z", run_id: "run-1", step, event: "phase.started", job_id: jobId, properties: {} }) as unknown as KilnEvent;

const page = (status: StatusJobView, events: KilnEvent[] = []) =>
  buildJobPageView(jobDetail({ job: status, events, maxFixRounds: 2 }), { running: status.state === "running", cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: 15 * 60 * 1000, now });

describe("the job page payload", () => {
  it("puts Approve, Reject and Revise in a decision card, with the verdicts and the escaped ask", () => {
    const view = page(
      job("gate-1", "needs-human", { canApprove: true, canReject: true, canRevise: true, steps: steps(7), gates: [{ stepId: "approve", prompt: "Approve <b>it</b>?", choices: ["approve", "reject"], artifacts: [], reviews: [] }] }),
    );
    assert.equal(view.stateWord, "needs you");
    assert.ok(view.decision);
    assert.deepEqual([view.actions.approve, view.actions.reject, view.actions.revise], [true, true, true]);
    assert.equal(view.failure, undefined);
    assert.equal(view.now, undefined);
    assert.doesNotMatch(view.decision.html, /<b>it<\/b>/);
    // The decision card carries the ask, so the header does not repeat it.
    assert.equal(view.askHtml, undefined);
  });

  it("puts what went wrong, and Retry, on a stuck job", () => {
    const view = page(job("dead-1", "dead", { steps: steps(1, "failed"), attemptCount: 3, lastFailureReason: "stalled" }));
    assert.ok(view.failure);
    assert.equal(view.failure.step, "Build");
    assert.equal(typeof view.failure.reason, "string");
    assert.equal(view.actions.retry, view.failure.retry);
    assert.equal(view.facts.attempt?.n, 3);
  });

  it("shows Now on a running job, with liveness and no decision or failure", () => {
    const view = page(job("run-1", "running", { steps: steps(3), stallActivityAt: new Date(now - 10_000).toISOString() }));
    assert.equal(view.now?.liveness.kind, "working");
    assert.equal(view.now?.step, "Security");
    assert.equal(view.decision, undefined);
    assert.equal(view.failure, undefined);
  });

  it("links a step once it has started, and groups steps that run together", () => {
    const view = page(job("run-1", "running", { steps: steps(3) }), [started("run-1", "spec")]);
    const pills = (view.progress?.groups ?? []).flatMap((group) => (group.kind === "pill" ? [group.pill] : group.kind === "parallel" ? group.pills : []));
    assert.equal(pills.find((pill) => pill.label === "Spec")?.href, "/jobs/run-1/steps/spec");
    assert.equal(pills.find((pill) => pill.label === "Land")?.href, undefined);
    assert.ok((view.progress?.groups ?? []).some((group) => group.kind !== "pill"));
  });

  it("offers the queue controls on a queued job, and Release when it is held", () => {
    const queued = page(job("q-1", "queued", { queuePosition: 1, queueReason: "ready" }));
    assert.deepEqual([queued.actions.next, queued.actions.hold, queued.actions.release], [true, true, false]);
    const held = page(job("q-2", "queued", { queuePosition: 2, held: true }));
    assert.deepEqual([held.actions.next, held.actions.hold, held.actions.release], [false, false, true]);
  });

  it("links the pull request only when its address is a safe one", () => {
    assert.deepEqual(page(job("pr-1", "in-review", { prUrl: "https://github.com/o/r/pull/9", prNumber: 9 })).facts.pr, { href: "https://github.com/o/r/pull/9", number: 9 });
    assert.equal(page(job("pr-2", "in-review", { prUrl: "javascript:alert(1)", prNumber: 9 })).facts.pr, undefined);
  });
});
