import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { ActivityFeed } from "../src/activity.js";
import type { KilnEvent } from "../src/events.js";
import { projectJob, startedPhaseIds } from "../src/job-view.js";
import type { StatusJobView } from "../src/report.js";
import { readStepResult, type StepRead } from "../src/step-result.js";
import { workflowStepPlan } from "../src/workflow.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function runDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kiln-step-"));
  dirs.push(dir);
  mkdirSync(join(dir, "artifacts"));
  return dir;
}

function artifact(dir: string, name: string, value: unknown): void {
  writeFileSync(join(dir, "artifacts", name), typeof value === "string" ? value : JSON.stringify(value));
}

/** The shape yak writes: loop bodies nested, agent steps carry `model`. */
const WORKFLOW = {
  name: "kiln-feature",
  version: "1",
  steps: [
    { id: "spec", kind: "agent", model: "opus", produces: "spec" },
    {
      id: "revise",
      kind: "loop",
      produces: "rounds",
      body: [
        { id: "build", kind: "agent", model: "opus", produces: "build" },
        { id: "verify", kind: "command", produces: "verify" },
        { id: "security", kind: "agent", model: "opus", produces: "security" },
        { id: "ux", kind: "agent", model: "sonnet", produces: "ux" },
        { id: "merge", kind: "agent", model: "sonnet", produces: "merge" },
      ],
    },
    { id: "approver", kind: "agent", model: "opus", produces: "decision" },
    { id: "approve", kind: "gate", produces: "approval" },
    { id: "land", kind: "command" },
  ],
};

describe("readStepResult", () => {
  it("reads each kind from the step's produces artifact, newest round first", () => {
    const dir = runDir();
    writeFileSync(join(dir, "workflow.json"), JSON.stringify(WORKFLOW));
    artifact(dir, "spec.json", { goal: "Ship it.", design: "Small.", acceptance: "- [ ] AC1" });
    artifact(dir, "build.1.json", { status: "BLOCKED", summary: "round one" });
    artifact(dir, "build.2.json", { status: "READY", summary: "round two" });
    artifact(dir, "build.10.json", { status: "READY", summary: "round ten" });
    artifact(dir, "verify.1.json", { stdout: Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join("\n"), stderr: "boom", exitCode: 1 });
    artifact(dir, "security.1.json", { verdict: "CHANGES", findings: "- fix it" });
    artifact(dir, "merge.1.json", { verdict: "CHANGES", markdown: "- [must] src/a.ts:3 fix it (security)", findings: [{ severity: "must", file: "src/a.ts", line: 3, summary: "fix it", lenses: ["security"] }] });
    artifact(dir, "decision.json", { decision: "APPROVE", reason: "All good." });

    assert.deepEqual(readStepResult(dir, "spec"), {
      result: { kind: "spec", goal: "Ship it.", design: "Small.", acceptance: "- [ ] AC1" },
      model: "opus",
      stepKind: "agent",
    });
    assert.deepEqual(readStepResult(dir, "build").result, { kind: "build", status: "READY", summary: "round ten" });
    const verify = readStepResult(dir, "verify");
    assert.equal(verify.stepKind, "command");
    assert.equal(verify.model, undefined);
    assert.equal(verify.result.kind, "verify");
    if (verify.result.kind === "verify") {
      assert.equal(verify.result.exitCode, 1);
      const lines = verify.result.tail.split("\n");
      assert.equal(lines.length, 40);
      assert.equal(lines[0], "line 12");
      assert.equal(lines.at(-1), "boom");
    }
    assert.deepEqual(readStepResult(dir, "security").result, { kind: "review", verdict: "CHANGES", findings: "- fix it" });
    assert.deepEqual(readStepResult(dir, "ux").result, { kind: "none" });
    // The merged review shows its readable list, not the structured array.
    assert.deepEqual(readStepResult(dir, "merge").result, { kind: "review", verdict: "CHANGES", findings: "- [must] src/a.ts:3 fix it (security)" });
    assert.deepEqual(readStepResult(dir, "approver"), {
      result: { kind: "approver", decision: "APPROVE", reason: "All good." },
      model: "opus",
      stepKind: "agent",
    });
    assert.deepEqual(readStepResult(dir, "approve").result, { kind: "none" });
    assert.deepEqual(readStepResult(dir, "land"), { result: { kind: "none" }, stepKind: "command" });
  });

  it("reads a null exit code as killed and rejects malformed files", () => {
    const dir = runDir();
    artifact(dir, "verify.json", { stdout: "", stderr: "Killed", exitCode: null });
    artifact(dir, "build.json", { status: "READY" });
    artifact(dir, "spec.json", "{not json");
    assert.deepEqual(readStepResult(dir, "verify").result, { kind: "verify", exitCode: null, tail: "Killed" });
    assert.deepEqual(readStepResult(dir, "build").result, { kind: "none" });
    assert.deepEqual(readStepResult(dir, "spec").result, { kind: "none" });
    assert.deepEqual(readStepResult(undefined, "spec").result, { kind: "none" });
  });

  it("falls back to the step id without workflow.json and never uses a produces name that fails the check", () => {
    const outside = runDir();
    const dir = join(outside, "run");
    mkdirSync(join(dir, "artifacts"), { recursive: true });
    // A file one level up that a ../ produces name would reach.
    writeFileSync(join(outside, "secret.json"), JSON.stringify({ decision: "APPROVE", reason: "leaked" }));
    artifact(dir, "approver.json", { decision: "ESCALATE", reason: "fallback" });
    assert.deepEqual(readStepResult(dir, "approver").result, { kind: "approver", decision: "ESCALATE", reason: "fallback" });

    writeFileSync(
      join(dir, "workflow.json"),
      JSON.stringify({ steps: [{ id: "approver", kind: "agent", model: "opus", produces: "../../secret" }] }),
    );
    const read = readStepResult(dir, "approver");
    assert.deepEqual(read.result, { kind: "none" });
    assert.equal(read.model, "opus");
    assert.deepEqual(readStepResult(dir, "../secret").result, { kind: "none" });
  });

  it("picks the kind by step id when produces names a different artifact", () => {
    const dir = runDir();
    writeFileSync(
      join(dir, "workflow.json"),
      JSON.stringify({
        steps: [
          { id: "build", kind: "agent", model: "opus", produces: "patch" },
          { id: "code", kind: "agent", model: "sonnet", produces: "code-review" },
        ],
      }),
    );
    artifact(dir, "patch.1.json", { status: "READY", summary: "from patch" });
    artifact(dir, "build.json", { status: "BLOCKED", summary: "wrong file" });
    artifact(dir, "code-review.json", { verdict: "PASS", findings: "none" });
    assert.deepEqual(readStepResult(dir, "build"), {
      result: { kind: "build", status: "READY", summary: "from patch" },
      model: "opus",
      stepKind: "agent",
    });
    assert.deepEqual(readStepResult(dir, "code").result, { kind: "review", verdict: "PASS", findings: "none" });
  });
});

function job(overrides: Partial<StatusJobView> & Pick<StatusJobView, "jobId" | "state">): StatusJobView {
  return {
    title: overrides.jobId,
    repo: "web",
    workflow: "feature",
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
    ...overrides,
  };
}

function event(partial: Pick<KilnEvent, "event" | "properties"> & Partial<KilnEvent>): KilnEvent {
  return {
    id: partial.id ?? "evt",
    ts: partial.ts ?? "2026-11-09T04:00:00.000Z",
    job_id: "SAMPLE-1",
    run_id: "run-1",
    step: partial.step === undefined ? null : partial.step,
    ...partial,
  } as KilnEvent;
}

function featureJob(current: string): StatusJobView {
  const plan = workflowStepPlan("feature");
  const at = plan.indexOf(current);
  return job({
    jobId: "SAMPLE-1",
    state: "running",
    logPath: "/k/log.txt",
    steps: plan.map((id, index) => ({ id, phase: index < at ? ("done" as const) : index === at ? ("current" as const) : ("pending" as const) })),
  });
}

const EVENTS: KilnEvent[] = [
  event({ id: "s1", event: "phase.started", step: "spec", properties: {}, ts: "2026-11-09T04:00:00.000Z" }),
  event({ id: "s2", event: "phase.finished", step: "spec", properties: { outcome: "completed" }, ts: "2026-11-09T04:01:06.000Z" }),
  event({ id: "b1", event: "phase.started", step: "build", properties: { iteration: 1 }, ts: "2026-11-09T04:01:06.000Z" }),
  event({ id: "b2", event: "phase.finished", step: "build", properties: { outcome: "completed", iteration: 1 }, ts: "2026-11-09T04:05:00.000Z" }),
  event({ id: "v1", event: "phase.started", step: "verify", properties: { iteration: 1 }, ts: "2026-11-09T04:05:00.000Z" }),
  event({ id: "v2", event: "phase.finished", step: "verify", properties: { outcome: "completed", iteration: 1 }, ts: "2026-11-09T04:06:00.000Z" }),
  event({ id: "u1", event: "phase.started", step: "ux", properties: { iteration: 1 }, ts: "2026-11-09T04:06:00.000Z" }),
  event({ id: "x1", event: "phase.started", step: "security", properties: { iteration: 1 }, ts: "2026-11-09T04:06:00.000Z" }),
];

const FEED: ActivityFeed = {
  running: true,
  phase: "ux",
  cursor: "c1",
  raw: "",
  events: [
    { at: "2026-11-09T04:00:10.000Z", phase: "spec", kind: "command", role: "action", summary: "Ran ls" },
    { at: "2026-11-09T04:02:00.000Z", phase: "build", kind: "message", role: "note", summary: "Reading <script>alert(1)</script> the helper." },
    { at: "2026-11-09T04:02:10.000Z", phase: "build", kind: "command", role: "action", summary: "Ran npm test" },
    { at: "2026-11-09T04:02:20.000Z", phase: "build", kind: "command", role: "action", summary: "Ran npm run build" },
    { at: "2026-11-09T04:02:30.000Z", phase: "build", kind: "edit", role: "action", summary: "Edit src/a.ts +3 -1" },
    { at: "2026-11-09T04:02:40.000Z", phase: "build", kind: "edit", role: "action", summary: "Edit src/a.ts +1 -1" },
    { at: "2026-11-09T04:02:50.000Z", phase: "build", kind: "edit", role: "action", summary: "Write src/b.ts +9 -0" },
    { at: "2026-11-09T04:07:00.000Z", phase: "ux", kind: "message", role: "note", summary: "Looking at the page." },
  ],
};

describe("started steps", () => {
  it("uses one started rule for sections, the step list, and the route", () => {
    const view = projectJob(featureJob("ux"), EVENTS);
    assert.deepEqual([...startedPhaseIds(view, FEED)].sort(), ["build", "security", "spec", "ux", "verify"]);
    // Output alone starts a step, and a job waiting out a backoff has no live phase.
    const quiet = projectJob({ ...featureJob("ux"), state: "queued" }, []);
    assert.deepEqual([...startedPhaseIds(quiet, { phase: "ux", events: [] })], []);
    assert.deepEqual([...startedPhaseIds(quiet, { phase: "ux", events: [FEED.events[0]!] })], ["spec"]);
  });
});
