import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildBoard, statsFor } from "../src/board-view.js";
import type { KilnEvent } from "../src/events.js";
import { QUIET_AFTER_MS } from "../src/job-view.js";
import { buildPipelineView, type CardView } from "../src/pipeline-view.js";
import type { StatusJobView, StatusState } from "../src/report.js";
import { allJobs } from "../src/view-helpers.js";
import { workflowStepPlan } from "../src/workflow.js";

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
function event(jobId: string, name: string, ts: string, properties: Record<string, unknown> = {}, step: string | null = null): KilnEvent {
  seq += 1;
  return { id: `e${seq}`, ts, run_id: "run-1", step, event: name, job_id: jobId, properties } as unknown as KilnEvent;
}

function view(
  jobs: StatusJobView[],
  events: KilnEvent[] = [],
  diff?: (job: StatusJobView) => { path: string; added: number; removed: number }[] | undefined,
  plans: Record<string, string[][]> = {},
) {
  const board = buildBoard(jobs, events, diff);
  const stats = statsFor(events, { window: "today" });
  return buildPipelineView(allJobs(board), { stallTimeoutMs: stall, now }, stats, plans);
}

function find(cards: CardView[], id: string): CardView {
  const found = cards.find((c) => c.jobId === id);
  assert.ok(found, `missing card ${id}`);
  return found;
}

describe("issue key", () => {
  it("shows the Jira key unless the title already carries it", () => {
    const view = buildPipelineView(
      allJobs(buildBoard([
        job("a", "queued", { source: { kind: "jira", ref: "AIAGP-12" } }),
        job("b", "queued", { title: "AIAGP-13: fix it", source: { kind: "jira", ref: "AIAGP-13" } }),
        job("c", "queued", { source: { kind: "file", ref: "/x.md" } }),
      ], [])),
      { stallTimeoutMs: stall, now },
      statsFor([], { window: "today" }),
    );
    const keys = Object.fromEntries(view.cards.map((card) => [card.jobId, card.issueKey]));
    assert.deepEqual(keys, { a: "AIAGP-12", b: undefined, c: undefined });
  });

  it("reaches the Needs you card too", () => {
    const v = view([job("gate", "needs-human", { canApprove: true, steps: steps(8), source: { kind: "jira", ref: "AIAGP-14" } })]);
    assert.equal(v.inbox.items[0]?.issueKey, "AIAGP-14");
  });
});

describe("pipeline view", () => {
  it("groups cards by column in order, counts the three that need attention, and lists repos and workflows", () => {
    const v = view([
      job("done-1", "done"),
      job("run-1", "running", { steps: steps(1), stallActivityAt: new Date(now - 10_000).toISOString() }),
      job("gate-1", "needs-human", { canApprove: true, steps: steps(8) }),
      job("dead-1", "dead", { steps: steps(1, "failed"), repo: "api", workflow: "fix" }),
    ]);
    assert.deepEqual(v.cards.map((c) => c.column), ["running", "needs-you", "needs-hand", "done"]);
    assert.deepEqual(v.counts, { running: 1, needsYou: 1, hand: 1, queued: 0 });
    assert.deepEqual(v.repos, ["api", "web"]);
    assert.deepEqual(v.workflows, ["feature", "fix"]);
  });

  it("gives a running card its track, step N of M with how long it ran, and the newest note", () => {
    const events = [event("run-1", "phase.started", new Date(now - 7 * 60_000).toISOString(), {}, "build")];
    const v = view(
      [
        job("run-1", "running", {
          steps: steps(1),
          stallActivityAt: new Date(now - 10_000).toISOString(),
          latestNote: "Edit src/reliability.ts +42 -6",
          latestNoteAt: new Date(now - 10_000).toISOString(),
        }),
        job("run-2", "running", { steps: steps(1), stallActivityAt: new Date(now - 10_000).toISOString() }),
      ],
      events,
    );
    const live = find(v.cards, "run-1");
    assert.equal(live.track?.label, "Step 2 of 9: Build");
    assert.equal(live.track?.segs.length, 9);
    assert.equal(live.track?.segs.filter((s) => s.cls === "current").length, 1);
    assert.equal(live.track?.segs.filter((s) => s.cls === "done").length, 1);
    assert.deepEqual(live.running?.step, { label: "Build", meta: "step 2 of 9, 7m", index: 2, total: 9, elapsed: "7m" });
    assert.equal(live.running?.note, "Edit src/reliability.ts +42 -6");
    assert.equal(find(v.cards, "run-2").running?.note, undefined);
    assert.equal(live.workflowLabel, "Feature");
    assert.ok(live.repoTone >= 1 && live.repoTone <= 6);
  });

  it("says quiet for Nm or stalled, and Working while it works", () => {
    const v = view([
      job("busy", "running", { steps: steps(1), stallActivityAt: new Date(now - 10_000).toISOString() }),
      job("quiet", "running", { steps: steps(1), stallActivityAt: new Date(now - QUIET_AFTER_MS - 3 * 60_000).toISOString() }),
      job("stuck", "running", { steps: steps(1), stallActivityAt: new Date(now - stall - 1).toISOString() }),
    ]);
    assert.deepEqual(find(v.cards, "busy").running?.liveness, { kind: "working", label: "Working" });
    assert.deepEqual(find(v.cards, "quiet").running?.liveness, { kind: "quiet", label: "quiet for 5m" });
    assert.deepEqual(find(v.cards, "stuck").running?.liveness, { kind: "stalled", label: "stalled" });
  });

  it("keeps queued cards in launch order with position, reason, and no track", () => {
    const v = view([
      job("q-3", "queued", { queuePosition: 3, queueReason: "ready" }),
      job("q-1", "queued", { queuePosition: 1, queueReason: "moved to front" }),
      job("q-2", "blocked", { queuePosition: 2, queueReason: "waits for q-1", dependsOn: [{ jobId: "q-1", state: "queued" }] }),
      job("q-4", "blocked", { queuePosition: 4, queueReason: "waits for gone-1", dependsOn: [{ jobId: "gone-1", state: "missing" }] }),
      job("q-5", "queued", { queuePosition: 5, queueReason: "held", held: true }),
      job("q-6", "queued", { queuePosition: 6, queueReason: "retries at 2026-11-20T13:00:00.000Z" }),
    ]);
    assert.deepEqual(v.cards.map((c) => c.jobId), ["q-1", "q-2", "q-3", "q-4", "q-5", "q-6"]);
    assert.deepEqual(find(v.cards, "q-1").queued, { position: 1, held: false, why: { kind: "plain", text: "Next up" } });
    assert.deepEqual(find(v.cards, "q-3").queued?.why, { kind: "plain", text: "Ready" });
    assert.deepEqual(find(v.cards, "q-2").queued?.why, { kind: "waits", text: "Title q-1" });
    assert.deepEqual(find(v.cards, "q-4").queued?.why, { kind: "waits", text: "gone-1" });
    assert.deepEqual(find(v.cards, "q-5").queued, { position: 5, held: true, why: { kind: "none" } });
    assert.deepEqual(find(v.cards, "q-6").queued?.why, { kind: "retry", at: "2026-11-20T13:00:00.000Z" });
    for (const c of v.cards) assert.equal(c.track, undefined);
  });

  it("gives a needs-you card the sentence, cost, and a Review link to the job page", () => {
    const events = [event("gate-1", "run.failed", "2026-11-20T10:00:00.000Z", { usd: 15.64 })];
    const v = view([job("gate-1", "needs-human", { canApprove: true, steps: steps(8) })], events);
    const c = find(v.cards, "gate-1");
    assert.equal(c.track?.label, "Step 9 of 9: Land");
    assert.equal(c.needsYou?.sentence, "Waiting for your decision on the build");
    assert.equal(c.cost, "$15.64");
    assert.deepEqual(c.needsYou?.action, { href: "/jobs/gate-1", label: "Review", external: false });
  });

  it("opens the pull request for a job waiting to merge, and only for a safe url", () => {
    const pr = { prNumber: 92, prUrl: "https://github.com/o/r/pull/92" };
    const v = view([job("j1", "in-review", pr), job("j2", "in-review", { ...pr, prUrl: "javascript:alert(1)" })]);
    assert.deepEqual(find(v.cards, "j1").needsYou?.action, { href: "https://github.com/o/r/pull/92", label: "Open PR #92", external: true });
    assert.equal(find(v.cards, "j1").needsYou?.sentence, "Pull request #92 is ready to merge");
    assert.deepEqual(find(v.cards, "j2").needsYou?.action, { href: "/jobs/j2", label: "Review", external: false });
  });

  it("gives a needs-a-hand card the failed step, the reason, and Retry", () => {
    const v = view([job("dead-1", "failed", { steps: steps(1, "failed"), launchError: "builder exploded" })]);
    const c = find(v.cards, "dead-1");
    assert.equal(c.track?.label, "Failed at Build");
    assert.equal(c.track?.segs.filter((s) => s.cls === "failed").length, 1);
    assert.equal(c.track?.segs.filter((s) => s.cls === "current").length, 0);
    assert.equal(c.hand?.reason, "Failed: builder exploded");
    assert.equal(c.hand?.retry, true);
  });

  it("gives a done card its outcome and every metric, and a cancelled one none", () => {
    const events = [
      event("merged", "run.started", "2026-11-20T09:00:00.000Z"),
      event("merged", "run.failed", "2026-11-20T09:20:00.000Z", { usd: 7.73 }),
      event("merged", "run.started", "2026-11-20T09:30:00.000Z"),
      event("merged", "run.finished", "2026-11-20T10:12:00.000Z", { status: "ok", usd: 20 }),
      event("merged", "pr.feedback", "2026-11-20T11:00:00.000Z", { round: 1, trigger: "ci" }),
    ];
    const v = view(
      [job("merged", "done", { prNumber: 88 }), job("stopped", "cancelled"), job("local", "done"), job("no", "rejected")],
      events,
      (item) =>
        item.jobId === "merged"
          ? [
              { path: "a.ts", added: 400, removed: 30 },
              { path: "b.ts", added: 12, removed: 8 },
            ]
          : undefined,
    );
    const merged = find(v.cards, "merged").done;
    assert.deepEqual(merged?.outcome, { label: "Merged #88", glyph: "git-merge" });
    assert.deepEqual(merged?.metrics, { cost: "$27.73", runTime: "1h 12m", added: 412, removed: 38, files: 2, fixRounds: 1 });
    assert.deepEqual(find(v.cards, "stopped").done?.metrics, {});
    assert.equal(find(v.cards, "stopped").done?.outcome.label, "Cancelled");
    assert.equal(find(v.cards, "local").done?.outcome.label, "Landed locally");
    assert.deepEqual(find(v.cards, "no").done?.outcome, { label: "Rejected", glyph: "circle-x" });
  });

  it("keeps the track label of a running, a failed and an in-review card", () => {
    const finished = NINE.map((id) => ({ id, phase: "done" as const }));
    const v = view([
      job("run", "running", { steps: steps(1) }),
      job("dead", "dead", { steps: steps(2, "failed") }),
      job("pr", "in-review", { prNumber: 92, deliver: "pr", steps: finished }),
    ]);
    assert.equal(find(v.cards, "run").track?.label, "Step 2 of 9: Build");
    assert.equal(find(v.cards, "dead").track?.label, "Failed at Verify");
    assert.equal(find(v.cards, "pr").track?.label, "Pull request #92 open");
  });

  it("words the done outcome from the step rule", () => {
    const finished = NINE.map((id) => ({ id, phase: "done" as const }));
    const v = view([
      job("merged", "done", { prNumber: 88, deliver: "pr", steps: finished }),
      job("no", "rejected", { steps: steps(8) }),
      job("stop", "cancelled", { steps: steps(1) }),
      job("find", "done", { workflow: "investigation", deliver: "pr", steps: [] }),
    ]);
    assert.equal(find(v.cards, "merged").done?.outcome.label, "Merged #88");
    assert.equal(find(v.cards, "no").done?.outcome.label, "Rejected");
    assert.equal(find(v.cards, "stop").done?.outcome.label, "Cancelled");
    assert.equal(find(v.cards, "find").done?.outcome.label, "Findings approved");
  });

  it("names each step of the feature track once, with Approver and Your decision and no Approve or Revise", () => {
    const plan = workflowStepPlan("feature");
    const at = plan.indexOf("build");
    const feature = job("SAMPLE-1", "running", {
      steps: plan.map((id, index) => ({ id, phase: index < at ? ("done" as const) : index === at ? ("current" as const) : ("pending" as const) })),
    });
    const titles = (find(view([feature]).cards, "SAMPLE-1").track?.segs ?? []).map((seg) => seg.label);
    assert.equal(titles.filter((t) => t === "Approver").length, 1);
    assert.equal(titles.filter((t) => t === "Your decision").length, 1);
    assert.equal(titles.filter((t) => t === "Approve").length, 0);
    assert.equal(titles.some((t) => /Revise/.test(t)), false);
  });

  it("reads the stats strip from the day's stats", () => {
    const events = [
      event("a", "run.started", "2026-11-20T09:00:00.000Z"),
      event("a", "run.failed", "2026-11-20T09:20:00.000Z", { usd: 1.5 }),
    ];
    const v = buildPipelineView([], { stallTimeoutMs: stall, now }, statsFor(events, { window: "30d", cap: 5, now: new Date(now) }));
    assert.equal(v.stats.cap, 5);
    assert.equal(v.stats.runsStarted, 1);
    assert.equal(v.stats.runsFailed, 1);
  });
});

describe("what the redesigned Pipeline reads", () => {
  it("lists the Inbox's items in the Inbox's order, stuck jobs included, with the total", () => {
    const v = view([
      job("gate", "needs-human", { canApprove: true, steps: steps(8), dependents: ["waiting"] }),
      job("up", "done"),
      job("stuck", "failed", { steps: steps(1, "failed") }),
      job("waiting", "queued", { dependsOn: [{ jobId: "gate", state: "needs-human" }] }),
      job("run", "running", { steps: steps(1), stallActivityAt: new Date(now - 10_000).toISOString() }),
    ]);
    assert.equal(v.inbox.total, 2);
    assert.deepEqual(v.inbox.items.map((i) => [i.jobId, i.kind, i.unblocks]), [["gate", "decide", 1], ["stuck", "stuck", 0]]);
    assert.equal(v.inbox.items[0]?.repo, "web");
    assert.equal(typeof v.inbox.items[0]?.repoTone, "number");
  });

  it("is empty when nothing waits on a person", () => {
    const v = view([job("run", "running", { steps: steps(1), stallActivityAt: new Date(now - 10_000).toISOString() })]);
    assert.deepEqual(v.inbox, { total: 0, items: [] });
  });

  it("counts the queued jobs", () => {
    const v = view([job("q1", "queued"), job("q2", "queued"), job("d", "done")]);
    assert.equal(v.counts.queued, 2);
  });

  it("splits a running card's step line into the parts the card lays out", () => {
    const events = [event("run-1", "step.started", "2026-11-20T11:42:00.000Z", {}, "build")];
    const v = view([job("run-1", "running", { steps: steps(1), stallActivityAt: new Date(now - 10_000).toISOString() })], events);
    const step = find(v.cards, "run-1").running?.step;
    assert.equal(step?.index, 2);
    assert.equal(step?.total, 9);
    assert.equal(step?.meta.startsWith("step 2 of 9"), true);
  });

  it("marks a done card finished today only on the server's current day", () => {
    const today = [event("a", "run.finished", "2026-11-20T10:00:00.000Z", { status: "ok" })];
    const earlier = [event("b", "run.finished", "2026-11-18T10:00:00.000Z", { status: "ok" })];
    const v = view([job("a", "done"), job("b", "done")], [...today, ...earlier]);
    assert.equal(find(v.cards, "a").done?.today, true);
    assert.equal(find(v.cards, "b").done?.today, false);
  });
});

describe("the phase chain", () => {
  const running = () => job("run-1", "running", { steps: steps(3), stallActivityAt: new Date(now - 10_000).toISOString() });

  it("rides on running, needs-you and stuck cards, and on no other", () => {
    const cards = view([
      running(),
      job("gate-1", "needs-human", { canApprove: true, steps: steps(7) }),
      job("dead-1", "dead", { steps: steps(1, "failed") }),
      job("q-1", "queued", { queuePosition: 1, queueReason: "ready" }),
      job("done-1", "done", { prNumber: 3 }),
    ]).cards;
    assert.ok(find(cards, "run-1").chain);
    assert.ok(find(cards, "gate-1").chain);
    assert.ok(find(cards, "dead-1").chain);
    assert.equal(find(cards, "q-1").chain, undefined);
    assert.equal(find(cards, "done-1").chain, undefined);
  });

  it("groups the reviews that run together, and draws a group not yet started as one quiet pill", () => {
    const chain = find(view([running()]).cards, "run-1").chain ?? [];
    const kinds = chain.map((group) => group.kind);
    assert.ok(kinds.includes("quiet") || kinds.includes("parallel"), JSON.stringify(kinds));
    const states = chain.flatMap((group) => (group.kind === "pill" ? [group.pill.state] : []));
    assert.equal(states[0], "done");
    assert.ok(states.includes("upcoming"));
  });

  it("follows the run's own plan: with no reviewer in it, nothing is grouped", () => {
    const flat = find(view([running()], [], undefined, { "run-1": NINE.map((id) => [id]) }).cards, "run-1").chain ?? [];
    assert.equal(flat.length, NINE.length);
    assert.ok(flat.every((group) => group.kind === "pill"));
  });

  it("marks the failed step, and the step waiting on you", () => {
    const failed = find(view([job("dead-1", "dead", { steps: steps(1, "failed") })]).cards, "dead-1").chain ?? [];
    assert.ok(failed.some((group) => group.kind === "pill" && group.pill.state === "failed"));
    const waiting = find(view([job("gate-1", "needs-human", { canApprove: true, steps: steps(7) })]).cards, "gate-1").chain ?? [];
    assert.ok(waiting.some((group) => group.kind === "pill" && group.pill.state === "human"));
  });
});
