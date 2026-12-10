import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { jobDetail } from "../src/board-view.js";
import type { ArtifactSet } from "../src/artifacts.js";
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

  it("says where the running step sits, and whether the job is sandboxed", () => {
    const view = page(job("run-1", "running", { steps: steps(3), sandboxed: true }), [started("run-1", "security")]);
    assert.deepEqual(view.now?.progress, { index: 4, total: 9, elapsed: "1h" });
    assert.equal(view.facts.sandboxed, true);
    assert.equal(page(job("run-2", "running", { steps: steps(3) })).facts.sandboxed, undefined);
  });

  it("sums cost per step for the cost bar, with the reviews as one segment", () => {
    const usage = (stepId: string, usd?: number) => ({ stepId, rounds: [], ...(usd !== undefined ? { usd } : {}) });
    const events = ["spec", "build", "security", "ux"].map((step) => started("run-1", step));
    const view = page(job("run-1", "running", { steps: steps(4), stepUsage: [usage("spec", 0.2), usage("build", 0.45), usage("security", 0.1), usage("ux", 0.24)] }), events);
    assert.deepEqual(
      view.body.costParts.map((part) => [part.label, Number(part.usd.toFixed(2))]),
      [["Spec", 0.2], ["Build", 0.45], ["Reviews", 0.34]],
    );
    assert.deepEqual(page(job("run-2", "running", { steps: steps(1) })).body.costParts, []);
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

  describe("the body", () => {
    const artifacts: ArtifactSet = {
      start: [{ name: "ask", stepId: "ask", kind: "ask", chip: "Ask", tone: "neutral", preview: "the ask", format: "markdown", body: "<script>alert(1)</script> **bold**" }],
      rounds: [
        {
          round: 1,
          latest: true,
          entries: [
            { name: "verify", stepId: "verify", kind: "verify", chip: "FAIL", tone: "bad", detail: "exit 1", preview: "tests failed", format: "text", body: "1 failing <b>x</b>" },
            { name: "approver", stepId: "approver", kind: "approver", chip: "APPROVE", tone: "pass", preview: "ok", format: "markdown", body: "fine" },
          ],
        },
      ],
    };
    const bodyOf = (status: StatusJobView, events: KilnEvent[] = [], set: ArtifactSet = artifacts) =>
      buildJobPageView(jobDetail({ job: status, events, maxFixRounds: 2 }), { running: false, cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: 15 * 60 * 1000, now }, set).body;

    it("lists started steps as rows, and links only those with a step page", () => {
      const body = bodyOf(job("b-1", "needs-human", { steps: steps(3) }), [started("b-1", "spec"), started("b-1", "build"), started("b-1", "fix-1")]);
      const ids = body.steps.map((row) => row.id);
      assert.ok(ids.includes("spec") && ids.includes("build"));
      assert.equal(body.steps.find((row) => row.id === "spec")?.href, "/jobs/b-1/steps/spec");
      assert.equal(body.steps.find((row) => row.id === "build")?.produced?.href, "#changes");
      assert.equal(body.open, undefined);
    });

    it("says nothing has started when no step has", () => {
      assert.deepEqual(bodyOf(job("b-2", "queued")).steps, []);
    });

    it("renders artifact markdown escaped, keeps text as text, and opens failing entries and the latest approver", () => {
      const side = bodyOf(job("b-3", "needs-human", { steps: steps(7) })).side;
      assert.doesNotMatch(side.start[0]?.html ?? "", /<script>/);
      const [verify, approver] = side.rounds[0]?.entries ?? [];
      assert.equal(verify?.text, "1 failing <b>x</b>");
      assert.equal(verify?.html, undefined);
      assert.deepEqual([verify?.open, approver?.open], [true, true]);
      assert.equal(side.rounds[0]?.rollup?.tone, "bad");
    });

    it("links the spec, log and findings pages only when they exist", () => {
      assert.deepEqual(bodyOf(job("b-4", "queued")).side.links, []);
    });

    it("tells what happens next, and that a finished job has nothing", () => {
      assert.match(bodyOf(job("b-5", "needs-human", { steps: steps(2) })).side.next, /\.$/);
      assert.equal(bodyOf(job("b-6", "done", { steps: NINE.map((id) => ({ id, phase: "done" as const })) })).side.next, "Nothing. This job is finished.");
    });

    it("reads the event history by run", () => {
      const body = bodyOf(job("b-7", "needs-human", { steps: steps(3) }), [started("b-7", "spec")]);
      assert.equal(body.timeline[0]?.label, "Run run-1");
      assert.ok((body.timeline[0]?.entries.length ?? 0) > 0);
    });
  });
});
