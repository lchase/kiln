import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAttention } from "../src/attention.js";
import { buildBoard, jobDetail } from "../src/board-view.js";
import { buildJobPageView } from "../src/job-page-view.js";
import type { KilnEvent } from "../src/events.js";
import { QUIET_AFTER_MS, doneMetrics } from "../src/job-view.js";
import type { StatusJobView, StatusState } from "../src/report.js";
import { needsYouSentence } from "../src/view-helpers.js";
import { statsFor } from "../src/board-view.js";

const now = Date.parse("2026-11-20T12:00:00.000Z");
const stall = 15 * 60 * 1000;

const NINE = ["spec", "build", "verify", "security", "ux", "ui", "code", "approver", "land"];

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

let seq = 0;
function event(jobId: string, name: string, ts: string, properties: Record<string, unknown> = {}): KilnEvent {
  seq += 1;
  return { id: `e${seq}`, ts, run_id: "run-1", step: null, event: name, job_id: jobId, properties } as unknown as KilnEvent;
}

describe("pipeline board", () => {
  it("holds the Approve, Reject, and Revise forms on the job page the needs-you Review link opens", () => {
    const gate = job("gate-1", "needs-human", {
      canApprove: true,
      canReject: true,
      canRevise: true,
      steps: steps(8),
      gates: [{ stepId: "approve", prompt: "Approve?", choices: ["approve", "reject"], artifacts: [], reviews: [] }],
    });
    const events = [event("gate-1", "run.failed", "2026-11-20T10:00:00.000Z", { usd: 15.64 })];
    const view = buildJobPageView(jobDetail({ job: gate, events, maxFixRounds: 2 }), { running: false, cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: 15 * 60 * 1000 });
    assert.deepEqual([view.actions.approve, view.actions.reject, view.actions.revise], [true, true, true]);
    assert.ok(view.decision, "the gate has a decision card for them to sit in");
    // The state chip reads "needs you", not the internal state name.
    assert.equal(view.stateWord, "needs you");
  });

  it("words the needs-you reason for a pull request", () => {
    const base = { state: "in-review", reason: "Pull request #92 is open", prNumber: 92, steps: [] };
    assert.equal(needsYouSentence(base), "Pull request #92 is ready to merge");
    assert.equal(needsYouSentence({ ...base, state: "needs-human", reason: "Conflicts with main: a.ts", prNumber: 91 }), "Pull request #91 conflicts with main");
    assert.equal(needsYouSentence({ ...base, state: "needs-human", reason: "Gate: approve?", prNumber: undefined }), "Waiting for your decision");
  });
});

describe("done metrics", () => {
  const view = { jobId: "j1", costUsd: 3.5, prNumber: 7 };
  const run = [
    event("j1", "run.started", "2026-11-20T09:00:00.000Z"),
    event("j1", "run.finished", "2026-11-20T09:45:00.000Z", { status: "ok" }),
    event("other", "run.finished", "2026-11-20T12:00:00.000Z", { status: "ok" }),
  ];

  it("reads cost, run time, diff, files, and fix rounds", () => {
    const metrics = doneMetrics(view, [...run, event("j1", "pr.feedback", "2026-11-20T10:00:00.000Z")], [{ added: 3, removed: 1 }]);
    assert.deepEqual(metrics, { costUsd: 3.5, runMs: 45 * 60_000, added: 3, removed: 1, files: 1, fixRounds: 1 });
  });

  it("leaves each metric out when its source is missing", () => {
    assert.equal(doneMetrics({ ...view, costUsd: null }, run).costUsd, undefined);
    assert.equal(doneMetrics(view, run.filter((item) => item.event !== "run.finished")).runMs, undefined);
    assert.equal(doneMetrics(view, run.filter((item) => item.event !== "run.started")).runMs, undefined);
    const noDiff = doneMetrics(view, run);
    assert.equal(noDiff.added, undefined);
    assert.equal(noDiff.removed, undefined);
    assert.equal(noDiff.files, undefined);
    assert.equal(doneMetrics({ jobId: "j1", costUsd: 1 }, run).fixRounds, undefined);
    assert.equal(doneMetrics(view, run).fixRounds, 0);
    assert.deepEqual(doneMetrics({ jobId: "j1", costUsd: null }, []), {});
  });
});
