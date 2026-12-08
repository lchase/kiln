import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityFeed } from "../src/activity.js";
import { jobDetail } from "../src/board-view.js";
import type { KilnEvent } from "../src/events.js";
import type { StatusJobView } from "../src/report.js";
import { buildStepPageView } from "../src/step-page-view.js";
import type { StepRead } from "../src/step-result.js";
import { workflowStepPlan } from "../src/workflow.js";

const clock = { stallTimeoutMs: 15 * 60 * 1000, now: Date.parse("2026-11-09T04:10:00.000Z") };

function event(partial: Pick<KilnEvent, "event" | "properties"> & Partial<KilnEvent>): KilnEvent {
  return { id: partial.id ?? "evt", ts: partial.ts ?? "2026-11-09T04:00:00.000Z", job_id: "SAMPLE-1", run_id: "run-1", step: partial.step === undefined ? null : partial.step, ...partial } as KilnEvent;
}

function featureJob(current: string): StatusJobView {
  const plan = workflowStepPlan("feature");
  const at = plan.indexOf(current);
  return {
    jobId: "SAMPLE-1",
    title: "SAMPLE-1",
    repo: "web",
    workflow: "feature",
    state: "running",
    logPath: "/k/log.txt",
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
    steps: plan.map((id, index) => ({ id, phase: index < at ? ("done" as const) : index === at ? ("current" as const) : ("pending" as const) })),
  };
}

const EVENTS: KilnEvent[] = [
  event({ id: "s1", event: "phase.started", step: "spec", properties: {}, ts: "2026-11-09T04:00:00.000Z" }),
  event({ id: "s2", event: "phase.finished", step: "spec", properties: { outcome: "completed" }, ts: "2026-11-09T04:01:06.000Z" }),
  event({ id: "b1", event: "phase.started", step: "build", properties: { iteration: 1 }, ts: "2026-11-09T04:01:06.000Z" }),
  event({ id: "b2", event: "phase.finished", step: "build", properties: { outcome: "completed", iteration: 1 }, ts: "2026-11-09T04:05:00.000Z" }),
  event({ id: "u1", event: "phase.started", step: "ux", properties: { iteration: 1 }, ts: "2026-11-09T04:06:00.000Z" }),
];

const FEED: ActivityFeed = {
  running: true,
  phase: "ux",
  cursor: "c1",
  raw: "",
  events: [
    { at: "2026-11-09T04:02:00.000Z", phase: "build", kind: "message", role: "note", summary: "Reading <script>alert(1)</script> the helper." },
    { at: "2026-11-09T04:02:10.000Z", phase: "build", kind: "command", role: "action", summary: "Ran npm test" },
    { at: "2026-11-09T04:02:30.000Z", phase: "build", kind: "edit", role: "action", summary: "Edit src/a.ts +3 -1" },
    { at: "2026-11-09T04:02:40.000Z", phase: "build", kind: "edit", role: "action", summary: "Edit src/a.ts +1 -1" },
    { at: "2026-11-09T04:07:00.000Z", phase: "ux", kind: "message", role: "note", summary: "Looking at the page." },
  ],
};

const view = (stepId: string, read: StepRead = { result: { kind: "none" } }, status = featureJob("ux")) =>
  buildStepPageView(jobDetail({ job: status, events: EVENTS, maxFixRounds: 2, diffFiles: [{ path: "src/a.ts", added: 3, removed: 1 }] }), FEED, stepId, read, clock);

describe("the step page payload", () => {
  it("lists every plan step in order, groups the reviews, links started steps only, and marks the selected one", () => {
    const { nav } = view("build");
    const flat = nav.flatMap((item) => (item.kind === "step" ? [item] : item.rows));
    assert.deepEqual(flat.map((row) => row.label).slice(0, 5), ["Spec", "Build", "Verify", "Security", "UX"]);
    const reviews = nav.find((item) => item.kind === "group");
    assert.equal(reviews?.label, "Reviews");
    assert.deepEqual(flat.filter((row) => row.current).map((row) => row.id), ["build"]);
    assert.equal(flat.find((row) => row.id === "build")?.href, "/jobs/SAMPLE-1/steps/build");
    assert.equal(flat.find((row) => row.id === "land")?.href, undefined);
    assert.equal(flat.find((row) => row.id === "ux")?.state, "running");
  });

  it("gives round, state and duration, who ran it, and the counts", () => {
    const build = view("build", { result: { kind: "none" }, model: "opus", stepKind: "agent" }).step;
    assert.deepEqual(build.bits, ["round 1", "done in 3m 54s"]);
    assert.equal(build.who, "builder, opus");
    assert.deepEqual([build.commands, build.files], [1, 1]);
    assert.equal(build.running, false);
    const ux = view("ux", { result: { kind: "none" }, model: "sonnet" }).step;
    assert.deepEqual(ux.bits.slice(0, 2), ["round 1", "running 4m"]);
    assert.equal(ux.running, true);
  });

  it("carries only that step's events, as plain text for the page to escape", () => {
    const { events } = view("build");
    assert.equal(events.length, 4);
    assert.ok(events.every((item) => item.at < "2026-11-09T04:07:00.000Z"));
    assert.equal(events[0]?.summary, "Reading <script>alert(1)</script> the helper.");
  });

  it("renders result prose escaped and reports a verify outcome", () => {
    const spec = view("spec", { result: { kind: "spec", goal: "Ship <script>x</script>", design: "", acceptance: "- [ ] AC1" } }).result;
    assert.equal(spec.kind, "spec");
    if (spec.kind === "spec") {
      assert.doesNotMatch(spec.sections[0]?.html ?? "", /<script>/);
      assert.equal(spec.sections[1]?.html, "");
    }
    const verify = view("verify", { result: { kind: "verify", exitCode: 1, tail: "boom" } }, featureJob("ux")).result;
    assert.deepEqual(verify, { kind: "verify", outcome: "failed, exit 1", tail: "boom" });
  });

  it("offers the raw log link only when the job has a log", () => {
    assert.equal(view("build").hasLog, true);
    assert.equal(view("build", undefined, { ...featureJob("ux"), logPath: undefined }).hasLog, false);
  });

  it("gives each result kind, with prose escaped and the facts as plain text", () => {
    const result = (read: StepRead["result"], id = "build") => view(id, { result: read }).result;
    const build = result({ kind: "build", status: "READY", summary: "Changed <b>two</b> files." });
    assert.equal(build.kind === "build" && build.status, "READY");
    assert.match(build.kind === "build" ? (build.sections[0]?.html ?? "") : "", /Changed &lt;b&gt;two&lt;\/b&gt; files\./);
    const killed = result({ kind: "verify", exitCode: null, tail: "" }, "verify");
    assert.deepEqual(killed, { kind: "verify", outcome: "killed, no exit code", tail: "" });
    assert.equal((result({ kind: "verify", exitCode: 0, tail: "ok" }, "verify") as { outcome: string }).outcome, "passed, exit 0");
    const review = result({ kind: "review", verdict: "CHANGES", findings: "- **blocking** `src/a.ts:3` fix <this>\n- nit: rename" }, "security");
    assert.equal(review.kind === "review" && review.verdict, "CHANGES");
    assert.match(review.kind === "review" ? (review.sections[0]?.html ?? "") : "", /fix &lt;this&gt;[\s\S]*nit: rename/);
    const decision = result({ kind: "approver", decision: "ESCALATE", reason: "Needs a person <now>." }, "approver");
    assert.equal(decision.kind === "approver" && decision.decision, "ESCALATE");
    assert.match(decision.kind === "approver" ? (decision.sections[0]?.html ?? "") : "", /Needs a person &lt;now&gt;\./);
    assert.deepEqual(result({ kind: "none" }, "land"), { kind: "none" });
  });
});
