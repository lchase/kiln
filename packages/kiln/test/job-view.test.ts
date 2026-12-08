import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QUIET_AFTER_MS, activityLiveness, progressSegments, projectJob, stepFocus, type JobView, type PipelineColumn, type StepMark } from "../src/job-view.js";
import type { ActivityFeed } from "../src/activity.js";
import type { ArtifactEntry, ArtifactSet } from "../src/artifacts.js";
import { buildAttention } from "../src/attention.js";
import { buildBoard, jobDetail } from "../src/board-view.js";
import { renderApp } from "../src/serve-page.js";
import { buildJobPageView, type JobPageView } from "../src/job-page-view.js";
import { renderMarkdown } from "../src/markdown.js";
import { kilnVersion } from "../src/project.js";
import type { StatusJobView } from "../src/report.js";
import { renderConsole } from "../src/serve-page.js";
import { cardsOf, columnIds } from "./pipeline-cards.js";
import type { KilnEvent } from "../src/events.js";
import { workflowStepPlan } from "../src/workflow.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pillsOf = (view: JobPageView) => (view.progress?.groups ?? []).flatMap((group) => (group.kind === "pill" ? [group.pill] : group.kind === "parallel" ? group.pills : []));

const FP = "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";

describe("newest note", () => {
  it("carries the newest note for a running job and omits it otherwise", () => {
    const note = { latestNote: "Tests pass. The token [redacted] is not needed.", latestNoteAt: "2026-11-26T21:40:11.000Z" };
    const running = projectJob(job({ jobId: "WEB-1", state: "running", ...note }), []);
    assert.equal(running.column, "running");
    assert.equal(running.latestNote, note.latestNote);
    assert.equal(running.latestNoteAt, note.latestNoteAt);

    const silent = projectJob(job({ jobId: "WEB-2", state: "running" }), []);
    assert.equal("latestNote" in silent, false);
    assert.equal("latestNoteAt" in silent, false);

    const done = projectJob(job({ jobId: "WEB-3", state: "done", ...note }), []);
    assert.notEqual(done.column, "running");
    assert.equal("latestNote" in done, false);
    assert.equal("latestNoteAt" in done, false);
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
    ...overrides,
  };
}

function event(partial: Pick<KilnEvent, "event" | "properties"> & Partial<KilnEvent>): KilnEvent {
  return {
    id: partial.id ?? "evt",
    ts: partial.ts ?? "2026-11-09T04:00:00.000Z",
    job_id: partial.job_id === undefined ? "SAMPLE-1" : partial.job_id,
    run_id: partial.run_id === undefined ? "run-1" : partial.run_id,
    step: partial.step === undefined ? null : partial.step,
    ...partial,
  } as KilnEvent;
}

const REVIEW_MARKDOWN = [
  "# Draft review",
  "",
  "The helper swallows errors.",
  "",
  "**Verdict:** Request changes",
  "",
  "- **warning** `src/app.ts:12` — Rename the helper.",
  "- **blocking** `src/auth.ts:4` — Do not log the token.",
].join("\n");
const REVIEW_RAW = JSON.stringify({
  markdown: REVIEW_MARKDOWN,
  findings: [
    { severity: "warning", file: "src/app.ts", line: 12, comment: "Rename the helper." },
    { severity: "blocking", file: "src/auth.ts", line: 4, comment: "Do not log the token." },
  ],
});

function reviewDecisionJob(): StatusJobView {
  const rendered = `Draft review for "SAMPLE-1"?\n\nApproving posts this draft as a pull request comment. Kiln does not approve the pull request or merge it.\n\n${REVIEW_MARKDOWN}`;
  return job({
    jobId: "SAMPLE-1",
    title: "SAMPLE-1 Tighten the helper",
    repo: "web",
    workflow: "review",
    state: "needs-human",
    canApprove: true,
    canReject: true,
    canRevise: true,
    source: { kind: "trigger", ref: "review:web:18:abcdef1234567890" },
    gates: [
      {
        stepId: "approve",
        prompt: 'Draft review for "SAMPLE-1"?',
        rendered,
        choices: ["approve", "reject"],
        artifacts: [
          { name: "input", summary: "title: SAMPLE-1 Tighten the helper" },
          { name: "draft", summary: REVIEW_RAW },
        ],
        reviews: [],
      },
    ],
    steps: [
      { id: "draft", phase: "done" },
      { id: "approve", phase: "current" },
    ],
    files: [
      {
        id: "spec",
        group: "Job",
        label: "spec.md",
        text: "Pull request: https://example.com/web/pull/18\nNumber: 18\nHead: abcdef1234567890\n",
      },
    ],
  });
}

describe("job view", () => {
  it("projects a review job into one deliverable with findings", () => {
    const raw = REVIEW_RAW;
    const reviewJob = reviewDecisionJob();
    const view = projectJob(
      reviewJob,
      [
        event({
          event: "phase.started",
          step: "draft",
          properties: {},
          ts: "2026-11-09T04:00:00.000Z",
        }),
        event({
          event: "phase.finished",
          step: "draft",
          properties: { outcome: "completed" },
          ts: "2026-11-09T04:02:00.000Z",
        }),
        event({
          event: "run.finished",
          step: null,
          properties: { status: "ok", usd: 0.42 },
          ts: "2026-11-09T04:03:00.000Z",
        }),
      ],
    );

    assert.equal(view.column, "needs-you");
    assert.equal(view.ask, 'Draft review for "SAMPLE-1"?');
    assert.equal(view.costUsd, 0.42);
    assert.equal(view.currentPhase, "Your decision");
    assert.deepEqual(
      view.phases.map((phase) => [phase.id, phase.status]),
      [
        ["draft", "done"],
        ["approve", "running"],
      ],
    );
    assert.equal(view.phases[0]?.durationMs, 120_000);
    assert.equal(view.deliverable?.kind, "review");
    if (view.deliverable?.kind !== "review") return;
    assert.equal(view.deliverable.verdict, "Request changes");
    assert.equal(view.deliverable.prNumber, 18);
    assert.equal(view.deliverable.prUrl, "https://example.com/web/pull/18");
    assert.equal(view.deliverable.headSha, "abcdef1234567890");
    assert.deepEqual(
      view.deliverable.findings.map((finding) => [finding.severity, finding.file, finding.line]),
      [
        ["blocking", "src/auth.ts", 4],
        ["warning", "src/app.ts", 12],
      ],
    );
    assert.match(view.deliverable.markdown, /The helper swallows errors/);
    assert.doesNotMatch(view.deliverable.markdown, /Draft review for "SAMPLE-1"/);
    assert.doesNotMatch(view.deliverable.markdown, /title:/);
    assert.equal(view.deliverable.markdown.includes("Do not log the token"), false);
    assert.equal(view.deliverable.raw, raw);
    assert.equal(view.evidence.filter((line) => line.includes("title:")).length, 0);
    assert.equal(view.evidence.filter((line) => line === raw).length, 0);
  });

  it("projects a failed job with a fingerprint into needs a hand", () => {
    const view = projectJob(
      job({
        jobId: "SAMPLE-2",
        title: "SAMPLE-2 Type error",
        state: "needs-human",
        stopReason: "fingerprint",
      }),
      [
        event({
          id: "fail",
          job_id: "SAMPLE-2",
          event: "run.failed",
          step: null,
          properties: { class: "deterministic", fingerprint: FP, detail: "type error" },
        }),
      ],
    );
    assert.equal(view.column, "needs-hand");
    assert.equal(view.hand, true);
    assert.equal(view.inbox, false);
    assert.equal(view.failureClass, "deterministic");
    assert.equal(view.fingerprint, "abcdef123456");
    assert.match(view.reason, /Same failure/);
    assert.match(view.reason, /deterministic/);
    assert.match(view.reason, /abcdef123456/);
    assert.equal(view.phases.at(-1)?.fingerprint, "abcdef123456");
  });

  it("projects a queued job into the queued column", () => {
    const view = projectJob(
      job({
        jobId: "SAMPLE-3",
        title: "SAMPLE-3 Wait",
        state: "queued",
        createdAt: "2026-11-09T03:00:00.000Z",
      }),
      [],
    );
    assert.equal(view.column, "queued");
    assert.equal(view.inbox, false);
    assert.equal(view.hand, false);
    assert.equal(view.phases.length, 0);
    assert.match(view.reason, /Queued/);
    assert.equal(view.since, "2026-11-09T03:00:00.000Z");
    assert.equal(view.costUsd, null);
    assert.equal(view.deliverable, undefined);
  });

  it("puts a queued job blocked on a missing test command in needs a hand", () => {
    const blocked = job({
      jobId: "SAMPLE-4",
      title: "SAMPLE-4 Missing test",
      repo: "web",
      state: "queued",
      launchBlock: {
        reason: "web has no test command",
        fix: { kind: "repo-setting", repo: "web", field: "test" },
      },
    });
    const view = projectJob(
      blocked,
      [
        event({
          id: "block",
          job_id: "SAMPLE-4",
          run_id: null,
          event: "launch.blocked",
          step: null,
          properties: {
            reason: "web has no test command",
            fix: { kind: "repo-setting", repo: "web", field: "test" },
          },
        }),
      ],
    );
    assert.equal(view.column, "needs-hand");
    assert.equal(view.hand, true);
    assert.equal(view.inbox, false);
    assert.equal(view.retry, false);
    assert.equal(view.reason, "Blocked: web has no test command");
    assert.equal(view.timeline[0]?.entries[0]?.summary, "Blocked · web has no test command");
    const html = renderConsole("", buildAttention([blocked]), {
      csrf: "token",
      repos: [{ name: "web", path: "/tmp/web", hasTest: false }],
      workflows: ["feature", "investigation"],
      workflowsNeedingTest: ["feature"],
      section: "repos",
    });
    assert.match(html, /Blocked: web has no test command/);
    assert.match(html, /href="\/settings\/repos\?repo=web&amp;field=test"/);
    assert.match(html, /Edit web in Settings/);
    assert.deepEqual(cardsOf([blocked])[0]?.launchFix, { repo: "web", field: "test" });
    assert.match(html, /id="intake-warn"/);
    assert.match(html, /data-workflow="feature"[^>]*data-needs-test="true"/);
    assert.match(html, /data-workflow="investigation"[^>]*data-needs-test="false"/);
    assert.match(html, /data-repo="web"[^>]*data-has-test="false"/);
    assert.doesNotMatch(html, /action="\/api\/jobs\/SAMPLE-4\/retry"/);
  });
});

describe("activity liveness", () => {
  const now = Date.parse("2026-11-15T18:00:00.000Z");
  const stall = 15 * 60 * 1000;

  it("classifies lastActivityAt as working, quiet, or stalled", () => {
    const running = (iso?: string, stallTimeoutMs = stall) =>
      activityLiveness({
        column: "running",
        ...(iso ? { lastActivityAt: iso } : {}),
        now,
        stallTimeoutMs,
      });
    assert.deepEqual(running(new Date(now - 30_000).toISOString()), { liveness: "working", label: "Working" });
    assert.deepEqual(running(new Date(now - QUIET_AFTER_MS).toISOString()), { liveness: "working", label: "Working" });
    assert.deepEqual(running(new Date(now - QUIET_AFTER_MS - 1).toISOString()), { liveness: "quiet", label: "quiet for 2m" });
    assert.deepEqual(running(new Date(now - 4 * 60_000).toISOString()), { liveness: "quiet", label: "quiet for 4m" });
    assert.deepEqual(running(new Date(now - stall).toISOString()), { liveness: "quiet", label: "quiet for 15m" });
    assert.deepEqual(running(new Date(now - stall - 1).toISOString()), { liveness: "stalled", label: "stalled" });
    assert.deepEqual(running(new Date(now - 60 * 60_000).toISOString(), 0), { liveness: "quiet", label: "quiet for 60m" });
    assert.equal(running(undefined).liveness, "idle");
    assert.equal(running("not-a-time").liveness, "idle");
    const fresh = new Date(now - 5_000).toISOString();
    for (const column of ["queued", "needs-you", "needs-hand", "done"] as const satisfies readonly PipelineColumn[]) {
      assert.equal(activityLiveness({ column, lastActivityAt: fresh, now, stallTimeoutMs: stall }).liveness, "idle", column);
    }
  });

  it("renders a step bar on the pipeline and the full stepper on the job", () => {
    const plan = [
      { id: "spec", phase: "done" as const },
      { id: "build", phase: "current" as const },
      { id: "verify", phase: "pending" as const },
      { id: "land", phase: "pending" as const },
    ];
    const working = job({
      jobId: "WEB-118",
      title: "Ship the weekly summary",
      state: "running",
      steps: plan,
      stallActivityAt: new Date(now - 45_000).toISOString(),
      specPath: "/tmp/spec.md",
      logPath: "/tmp/log.txt",
    });
    const quiet = job({
      jobId: "API-22",
      title: "Index the public catalog",
      repo: "api",
      state: "running",
      steps: [
        { id: "spec", phase: "done" },
        { id: "build", phase: "done" },
        { id: "verify", phase: "current" },
        { id: "land", phase: "pending" },
      ],
      stallActivityAt: new Date(now - 4 * 60_000).toISOString(),
    });
    const stalled = job({
      jobId: "API-23",
      title: "Wait on a stalled run",
      repo: "api",
      state: "running",
      steps: plan,
      stallActivityAt: new Date(now - stall - 1).toISOString(),
    });
    const queued = job({
      jobId: "WEB-104",
      title: "Queue the weekly digest",
      state: "queued",
      stallActivityAt: new Date(now - 5_000).toISOString(),
      steps: plan.map((step) => ({ ...step, phase: "pending" as const })),
    });
    const projected = projectJob(working, []);
    assert.equal(projected.stallActivityAt, working.stallActivityAt);
    assert.deepEqual(
      projected.steps.map((step) => [step.label, step.status]),
      [
        ["Spec", "done"],
        ["Build", "running"],
        ["Verify", "pending"],
        ["Land", "pending"],
      ],
    );

    const jobs = [working, quiet, stalled, queued];
    const attention = buildAttention(jobs);
    const board = buildBoard(jobs, []);
    const page = {
      csrf: "token",
      repos: [
        { name: "web", path: "/repos/web" },
        { name: "api", path: "/repos/api" },
      ],
      workflows: ["feature"],
      stallTimeoutMs: stall,
      now,
    };
    const cards = cardsOf(jobs, [], now);
    const running = (id: string) => cards.find((card) => card.jobId === id)?.running;
    assert.match(running("WEB-118")?.step?.meta ?? "", /^step 2 of 4/);
    assert.equal(running("WEB-118")?.liveness.kind, "working");
    assert.equal(cards.find((card) => card.jobId === "WEB-118")?.track?.segs.length, 4);
    assert.equal(running("API-22")?.liveness.kind, "quiet");
    assert.match(running("API-22")?.liveness.label ?? "", /quiet for 4m/);
    assert.equal(running("API-23")?.liveness.kind, "stalled");
    assert.equal(running("API-23")?.liveness.label, "stalled");
    assert.equal(running("WEB-104"), undefined);

    const view = buildJobPageView(jobDetail({ job: working, events: [], maxFixRounds: 2 }), { running: false, cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: stall, now });
    const pills = pillsOf(view);
    for (const label of ["Spec", "Build", "Verify", "Land"]) assert.ok(pills.some((pill) => pill.label === label), label);
    assert.equal(pills.find((pill) => pill.label === "Build")?.state, "current");
    assert.equal(view.now?.liveness.kind, "working");
    assert.deepEqual(view.body.side.links.map((link) => [link.label, link.href]), [["Spec", "/jobs/WEB-118/spec"], ["Raw log", "/jobs/WEB-118/log"]]);
  });
});

describe("markdown", () => {
  it("escapes html and does not link javascript urls", () => {
    const html = renderMarkdown(
      [
        "# Hi",
        "",
        "<script>alert(1)</script>",
        "",
        '<img src=x onerror="alert(1)">',
        "",
        "[x](javascript:alert(1))",
        "",
        "[ok](https://example.com/a)",
        "",
        "Use `&` in `a < b`.",
      ].join("\n"),
    );
    assert.match(html, /<h1>Hi<\/h1>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /href="javascript:/);
    assert.match(html, /href="https:\/\/example\.com\/a"/);
    assert.match(html, /<code>a &lt; b<\/code>/);
    assert.match(html, /&amp;/);
  });
});

describe("version badge", () => {
  it("reads the running package version", () => {
    const html = renderConsole("", buildAttention([]), { csrf: "", repos: [], workflows: [] });
    const version = kilnVersion();
    assert.match(version, /^\d+\.\d+\.\d+/);
    assert.match(html, new RegExp(`class="ver">v${version}</span>`));
  });
});

const FEATURE_LABELS = ["Spec", "Build", "Verify", "Security", "UX", "UI", "Code", "Standards", "Merged review", "Evidence", "Approver", "Your decision", "Land"];

function featureJob(current: string): StatusJobView {
  const plan = workflowStepPlan("feature");
  const at = plan.indexOf(current);
  return job({
    jobId: "SAMPLE-1",
    state: "running",
    steps: plan.map((id, index) => ({ id, phase: index < at ? ("done" as const) : index === at ? ("current" as const) : ("pending" as const) })),
  });
}

function loopEvents(): KilnEvent[] {
  return [
    event({ id: "s1", event: "phase.started", step: "spec", properties: {}, ts: "2026-11-09T04:00:00.000Z" }),
    event({ id: "s2", event: "phase.finished", step: "spec", properties: { outcome: "completed" }, ts: "2026-11-09T04:01:00.000Z" }),
    event({ id: "r1", event: "phase.started", step: "revise", properties: {}, ts: "2026-11-09T04:01:00.000Z" }),
    event({ id: "b1", event: "phase.started", step: "build", properties: { iteration: 1 }, ts: "2026-11-09T04:01:00.000Z" }),
    event({ id: "b2", event: "phase.finished", step: "build", properties: { outcome: "completed", iteration: 1 }, ts: "2026-11-09T04:05:00.000Z" }),
    event({ id: "b3", event: "phase.started", step: "build", properties: { iteration: 2 }, ts: "2026-11-09T04:10:00.000Z" }),
    event({ id: "r2", event: "phase.finished", step: "revise", properties: { outcome: "completed" }, ts: "2026-11-09T04:11:00.000Z" }),
  ];
}

describe("step list", () => {
  it("names each feature step once and leaves the revise loop out", () => {
    const view = projectJob(featureJob("build"), loopEvents());
    assert.deepEqual(
      view.steps.map((step) => step.label),
      FEATURE_LABELS,
    );
    assert.deepEqual(
      view.phases.map((phase) => phase.label),
      FEATURE_LABELS,
    );
    assert.equal(new Set(view.phases.map((phase) => phase.label)).size, view.phases.length);
    assert.equal(view.phases.some((phase) => phase.label === "Revise" || phase.id === "revise"), false);
  });

  it("keeps Build current with its round in round 2", () => {
    const view = projectJob(featureJob("build"), loopEvents());
    const build = view.phases.find((phase) => phase.id === "build");
    assert.equal(build?.status, "running");
    assert.equal(build?.iteration, 2);
    assert.equal(view.currentPhase, "Build");
    assert.equal(view.steps.find((step) => step.status === "running")?.label, "Build");
  });

  it("keeps a revise note on the gate phase", () => {
    const events = [
      ...loopEvents(),
      event({
        id: "g1",
        event: "gate.resolved",
        step: "approve",
        properties: { decision: "revise", note: "Split the helper." },
        ts: "2026-11-09T04:09:00.000Z",
      } as Pick<KilnEvent, "event" | "properties"> & Partial<KilnEvent>),
    ];
    const view = projectJob(featureJob("build"), events);
    const gate = view.phases.find((phase) => phase.label === "Your decision");
    assert.equal(gate?.note, "Split the helper.");
    assert.deepEqual(
      view.phases.map((phase) => phase.label),
      FEATURE_LABELS,
    );
  });

  it("lists Approver and Your decision once and no Revise in the step list", () => {
    const featured = featureJob("build");
    const events = loopEvents();
    const view = buildJobPageView(jobDetail({ job: featured, events, maxFixRounds: 2 }), { running: false, cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: 15 * 60 * 1000 });
    const labels = pillsOf(view).map((pill) => pill.label);
    assert.equal(labels.filter((label) => label === "Approver").length, 1);
    assert.equal(labels.filter((label) => label === "Your decision").length, 1);
    assert.equal(labels.includes("Approve"), false);
    assert.equal(labels.some((label) => /Revise/.test(label)), false);
    assert.equal(view.body.open?.label, "Build");
    assert.equal(view.body.open?.bits[0], "round 2");
  });

  it("leaves a local overlay workflow's loop out of the step list", () => {
    const dir = mkdtempSync(join(tmpdir(), "kiln-loop-"));
    try {
      writeFileSync(
        join(dir, "cycle.yaml"),
        [
          "name: kiln-cycle",
          'version: "1"',
          "steps:",
          "  - id: plan",
          "    agent: { prompt: plan }",
          "  - id: cycle",
          "    loop:",
          "      body:",
          "        - id: work",
          "          agent: { prompt: work }",
          "        - id: check",
          "          agent: { prompt: check }",
          "  - id: ship",
          "    agent: { prompt: ship }",
          "",
        ].join("\n"),
      );
      const plan = workflowStepPlan("cycle", dir);
      assert.deepEqual(plan, ["plan", "work", "check", "ship"]);
      const looped = job({
        jobId: "SAMPLE-1",
        workflow: "cycle",
        state: "running",
        steps: plan.map((id, index) => ({ id, phase: index === 0 ? ("done" as const) : index === 1 ? ("current" as const) : ("pending" as const) })),
      });
      const view = projectJob(looped, [
        event({ id: "c1", event: "phase.started", step: "cycle", properties: {} }),
        event({ id: "w1", event: "phase.started", step: "work", properties: { iteration: 1 } }),
        event({ id: "c2", event: "phase.finished", step: "cycle", properties: { outcome: "completed" } }),
      ]);
      assert.deepEqual(
        view.phases.map((phase) => phase.label),
        ["Plan", "Work", "Check", "Ship"],
      );
      assert.equal(view.phases.some((phase) => phase.id === "cycle"), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("progress segments", () => {
  const steps = (marks: [string, "done" | "current" | "failed" | "pending"][]) => marks.map(([id, phase]) => ({ id, phase }));
  const timed = (step: string, minutes: number): KilnEvent[] => [
    event({ id: `${step}-s`, event: "phase.started", step, properties: {}, ts: "2026-11-09T04:00:00.000Z" }),
    event({
      id: `${step}-f`,
      event: "phase.finished",
      step,
      properties: { outcome: "completed" },
      ts: new Date(Date.parse("2026-11-09T04:00:00.000Z") + minutes * 60_000).toISOString(),
    }),
  ];

  it("folds security, ux, ui, code, and standards into one Reviews segment", () => {
    const plan = workflowStepPlan("feature");
    const view = projectJob(featureJob("verify"), []);
    const segments = progressSegments(view);
    assert.deepEqual(
      segments.map((segment) => segment.label),
      ["Spec", "Build", "Verify", "Reviews", "Merged review", "Evidence", "Approver", "Your decision", "Land"],
    );
    assert.equal(segments.find((segment) => segment.id === "reviews")?.status, "pending");
    assert.ok(plan.includes("security"));

    const fold = (marks: ("done" | "current" | "failed" | "pending")[]) =>
      progressSegments(
        projectJob(
          job({
            jobId: "SAMPLE-1",
            state: "running",
            steps: steps([
              ["security", marks[0] ?? "pending"],
              ["ux", marks[1] ?? "pending"],
              ["ui", marks[2] ?? "pending"],
              ["code", marks[3] ?? "pending"],
            ]),
          }),
          [],
        ),
      );
    assert.equal(fold(["done", "failed", "current", "pending"])[0]?.status, "failed");
    assert.equal(fold(["done", "current", "pending", "pending"])[0]?.status, "running");
    assert.equal(fold(["done", "done", "done", "done"])[0]?.status, "done");
    assert.equal(fold(["done", "done", "pending", "pending"])[0]?.status, "pending");
    assert.equal(fold(["done", "done", "done", "done"]).length, 1);
  });

  it("sets a duration only once a segment is done or failed", () => {
    const events = [...timed("spec", 1), ...timed("security", 2), ...timed("ux", 3), ...timed("build", 4)];
    const view = projectJob(
      job({
        jobId: "SAMPLE-1",
        state: "running",
        steps: steps([
          ["spec", "done"],
          ["build", "current"],
          ["security", "done"],
          ["ux", "done"],
          ["ui", "done"],
          ["code", "done"],
          ["land", "failed"],
          ["after", "pending"],
        ]),
      }),
      events,
    );
    const byId = new Map(progressSegments(view).map((segment) => [segment.id, segment]));
    assert.equal(byId.get("spec")?.durationMs, 60_000);
    assert.equal(byId.get("build")?.status, "running");
    assert.equal(byId.get("build")?.durationMs, undefined);
    assert.equal(byId.get("reviews")?.status, "done");
    assert.equal(byId.get("reviews")?.durationMs, 5 * 60_000);
    assert.equal(byId.get("land")?.status, "failed");
    assert.equal(byId.get("land")?.durationMs, undefined);
    assert.equal(byId.get("after")?.durationMs, undefined);
  });
});

describe("pipeline board done column", () => {
  it("lists finished jobs newest first", () => {
    const plan = workflowStepPlan("feature");
    const done = (jobId: string, startedAt: string) =>
      job({ jobId, state: "done", startedAt, steps: plan.map((id) => ({ id, phase: "done" as const })) });
    const jobs = [done("OLD-1", "2026-11-01T10:00:00.000Z"), done("NEW-1", "2026-11-09T10:00:00.000Z"), done("MID-1", "2026-11-05T10:00:00.000Z")];
    const order = columnIds(jobs, "done");
    assert.ok(order.indexOf("NEW-1") >= 0 && order.indexOf("NEW-1") < order.indexOf("MID-1") && order.indexOf("MID-1") < order.indexOf("OLD-1"), order.join());
  });
});

describe("finished rows on the job lists", () => {
  const plan = workflowStepPlan("feature");
  const render = (jobs: StatusJobView[]) =>
    renderApp({
      css: "",
      section: "history",
      board: buildBoard(jobs, []),
      attention: buildAttention(jobs),
      page: { csrf: "token", repos: [{ name: "web", path: "/repos/web" }], workflows: ["feature"] },
    });

  it("say the outcome once, in the step list, not again as a reason and a history line", () => {
    const html = render([job({ jobId: "WEB-1", state: "done", prNumber: 7, steps: plan.map((id) => ({ id, phase: "done" as const })) })]);
    const row = html.slice(html.indexOf('id="job-WEB-1"'), html.indexOf("</article>", html.indexOf('id="job-WEB-1"')));
    assert.match(row, /Merged #7/);
    assert.doesNotMatch(row, /<p class="reason">/);
    assert.doesNotMatch(row, /merged · PR #7/);
  });

  it("keep the history line when no step list is drawn to carry the outcome", () => {
    const html = render([job({ jobId: "WEB-2", state: "done", prNumber: 7 })]);
    assert.match(html, /merged · PR #7/);
  });
});

describe("keyboard shortcuts panel", () => {
  it("is on every page, hidden, listing the keys serve.js handles, with a sidebar button to open it", () => {
    const jobs = [job({ jobId: "WEB-1", state: "done", steps: workflowStepPlan("feature").map((id) => ({ id, phase: "done" as const })) })];
    const page = { csrf: "token", repos: [{ name: "web", path: "/repos/web" }], workflows: ["feature"] };
    for (const section of ["pipeline", "history", "repos"] as const) {
      const html = renderApp({ css: "", section, board: buildBoard(jobs, []), attention: buildAttention(jobs), page });
      assert.match(html, /<aside class="shortcuts" id="shortcuts" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" hidden>/, section);
      assert.match(html, /<button class="tool-link" type="button" id="show-shortcuts">/, section);
      for (const key of ["j", "k", "Enter", "/", "g", "p", "r", "h", "t", "s", "?", "Esc"]) assert.ok(html.includes(`<kbd>${key}</kbd>`), `${section} ${key}`);
    }
  });
});

describe("cleanup buttons", () => {
  const plan = workflowStepPlan("feature");
  const done = (jobId: string, extra: Partial<StatusJobView> = {}) =>
    job({ jobId, state: "done", steps: plan.map((id) => ({ id, phase: "done" as const })), ...extra });
  const render = (section: "history" | "repos", jobs: StatusJobView[]) =>
    renderApp({
      css: "",
      section,
      board: buildBoard(jobs, []),
      attention: buildAttention(jobs),
      page: { csrf: "token", repos: [{ name: "web", path: "/repos/web" }], workflows: ["feature"] },
    });

  it("puts Remove finished on the job lists and marks only removable rows", () => {
    const jobs = [done("OK-1"), done("HELD-1", { dependents: ["OK-1"] })];
    for (const section of ["history", "repos"] as const) {
      const html = render(section, jobs);
      assert.match(html, /<button type="button" class="btn" id="remove-finished" hidden><\/button>/, section);
      assert.match(html, /<p class="meta bulk-status" id="bulk-status" role="status"><\/p>/, section);
      assert.match(html, /id="job-OK-1"[^>]*data-removable="true"/, section);
      assert.doesNotMatch(html, /id="job-HELD-1"[^>]*data-removable/, section);
    }
  });
});

describe("job list filter box", () => {
  it("is on History and the per-repo lists", () => {
    const plan = workflowStepPlan("feature");
    const jobs = [job({ jobId: "WEB-1", state: "done", steps: plan.map((id) => ({ id, phase: "done" as const })) })];
    const page = { csrf: "token", repos: [{ name: "web", path: "/repos/web" }], workflows: ["feature"] };
    const render = (section: "history" | "repos") =>
      renderApp({ css: "", section, board: buildBoard(jobs, []), attention: buildAttention(jobs), page });
    assert.match(render("history"), /<input type="search" id="job-filter"/);
    assert.match(render("repos"), /<input type="search" id="job-filter"/);
  });
});

describe("job page", () => {
  const now = Date.parse("2026-11-09T04:12:00.000Z");
  const idle: ActivityFeed = { running: false, cursor: "", events: [], raw: "" };
  const pageOf = (status: StatusJobView, events: KilnEvent[], activity: ActivityFeed = idle, extra: Partial<Parameters<typeof jobDetail>[0]> = {}, artifacts?: ArtifactSet) =>
    buildJobPageView(jobDetail({ job: status, events, maxFixRounds: 2, ...extra }), activity, undefined, { stallTimeoutMs: 15 * 60 * 1000, now }, artifacts);
  const loopFeed: ActivityFeed = {
    running: true,
    phase: "build",
    cursor: "c1",
    raw: "",
    events: [
      { at: "2026-11-09T04:00:10.000Z", phase: "spec", kind: "command", role: "action", summary: "Ran ls" },
      { at: "2026-11-09T04:10:05.000Z", phase: "build", kind: "message", role: "note", summary: "Reading the helper." },
      { at: "2026-11-09T04:10:20.000Z", phase: "build", kind: "command", role: "action", summary: "Ran npm test" },
    ],
  };
  const doneJob = (extra: Partial<StatusJobView> = {}) =>
    job({ jobId: "SAMPLE-1", state: "done", steps: workflowStepPlan("feature").map((id) => ({ id, phase: "done" as const })), ...extra });

  it("reads top to bottom for a running job: the open step first, finished steps as rows, then the side column", () => {
    const status = { ...featureJob("build"), specPath: "/k/spec.md", logPath: "/k/log.txt", attemptCount: 1, maxAttempts: 5, startedAt: "2026-11-09T04:00:00.000Z" };
    const view = pageOf(status, loopEvents(), loopFeed, { diffFiles: [{ path: "src/a.ts", added: 84, removed: 12 }], diffStat: "1 file changed" });
    assert.deepEqual(view.facts.attempt, { n: 1, max: 5 });
    assert.ok(view.facts.since);
    assert.equal(view.now?.step, "Build");
    assert.equal(view.now?.command, "npm test");
    assert.deepEqual([view.body.open?.id, view.body.open?.href], ["build", "/jobs/SAMPLE-1/steps/build"]);
    assert.deepEqual(view.body.open?.bits, ["round 2", "running 2m", "1 command"]);
    assert.equal(view.body.open?.running, true);
    assert.deepEqual(view.body.open?.events.map((item) => item.summary), ["Reading the helper.", "Ran npm test"]);
    // A step that is not running is one row, not a card with its own activity.
    assert.equal(view.body.steps.some((row) => row.id === "build"), false);
    const spec = view.body.steps.find((row) => row.id === "spec");
    assert.deepEqual([spec?.href, spec?.time, spec?.produced], ["/jobs/SAMPLE-1/steps/spec", "1m", { label: "Read the spec", href: "/jobs/SAMPLE-1/spec" }]);
    assert.deepEqual(view.body.side.files, { added: 84, removed: 12, files: [{ path: "src/a.ts", added: 84, removed: 12 }] });
    assert.deepEqual(view.body.side.links, [
      { label: "Spec", href: "/jobs/SAMPLE-1/spec" },
      { label: "Raw log", href: "/jobs/SAMPLE-1/log" },
    ]);
    assert.equal(view.body.side.next, "Verify, then Reviews, then Merged review, then Evidence, then Approver, then Your decision, then Land.");
    assert.ok((view.progress?.groups ?? []).some((group) => group.kind !== "pill"), "the reviews are grouped, not a plain row of pills");
    assert.deepEqual([view.actions.stop, view.actions.approve, view.actions.reject, view.actions.revise, view.actions.retry], [true, false, false, false, false]);
  });

  it("renders a markdown build summary in the Diff as markdown, and a real diffstat as plain text", () => {
    const md = pageOf(featureJob("build"), loopEvents(), loopFeed, { diffStat: "# Build: x\n\n## Changes\n- `a.ts` (new)" }).body.changes.diffStat;
    assert.match(md?.html ?? "", /<h1>Build: x<\/h1><h2>Changes<\/h2><ul><li><code>a\.ts<\/code> \(new\)<\/li><\/ul>/);
    assert.equal(md?.text, undefined);
    const stat = pageOf(featureJob("build"), loopEvents(), loopFeed, { diffStat: " a.ts | 3 ++-\n 1 file changed" }).body.changes.diffStat;
    assert.match(stat?.text ?? "", /a\.ts \| 3 \+\+-/);
    assert.equal(stat?.html, undefined);
  });

  it("has no Artifacts and no changed files when the run has produced nothing yet", () => {
    const side = pageOf(featureJob("build"), loopEvents(), loopFeed).body.side;
    assert.deepEqual([side.start, side.rounds, side.files], [[], [], undefined]);
  });

  it("gives the Artifacts Start, Changes, and each round, newest first", () => {
    const entry = (name: string, kind: ArtifactEntry["kind"], chip: string, tone: ArtifactEntry["tone"], extra: Partial<ArtifactEntry> = {}): ArtifactEntry => ({
      name,
      stepId: name === "decision" ? "approver" : name,
      kind,
      chip,
      tone,
      preview: `${name} preview`,
      format: "markdown",
      body: `## ${name} heading\n\n- point one`,
      ...extra,
    });
    const set: ArtifactSet = {
      start: [entry("input", "ask", "Ticket", "neutral"), entry("spec", "spec", "Design and 3 criteria", "neutral")],
      rounds: [
        { round: 2, latest: true, entries: [entry("verify", "verify", "PASS", "pass", { detail: "9 passed", format: "text", body: "ok <b>" }), entry("code", "review", "PASS", "pass"), entry("decision", "approver", "APPROVE", "pass")] },
        { round: 1, latest: false, entries: [entry("verify", "verify", "FAIL", "bad", { detail: "exit 1" }), entry("code", "review", "CHANGES", "warn", { detail: "1 must fix" })] },
      ],
    };
    const status = { ...featureJob("approve"), state: "needs-human" as const };
    const side = pageOf(status, loopEvents(), idle, { diffFiles: [{ path: "src/a.ts", added: 84, removed: 12 }] }, set).body.side;
    assert.deepEqual(side.rounds.map((round) => [round.round, round.latest]), [[2, true], [1, false]]);
    assert.deepEqual(side.rounds[0]?.rollup, { text: "All passed", tone: "pass" });
    assert.deepEqual(side.rounds[1]?.rollup, { text: "Verify failed and Code asked for changes", tone: "bad" });
    // Markdown is rendered, text is kept as text for the page to escape, and the net diff is one entry.
    assert.match(side.start[0]?.html ?? "", /<h2>input heading<\/h2>/);
    const verify = side.rounds[0]?.entries[0];
    assert.deepEqual([verify?.text, verify?.html, verify?.detail], ["ok <b>", undefined, "9 passed"]);
    assert.equal(side.files?.added, 84);
    // Failed and changes-requested entries open themselves, and so does the latest round's approver.
    assert.equal(side.rounds[1]?.entries.every((item) => item.open), true);
    assert.deepEqual(side.rounds[0]?.entries.map((item) => item.open), [false, false, true]);
  });

  it("shows the decision with verdicts and the three gate actions for a needs-you job", () => {
    const status = { ...featureJob("approve"), state: "needs-human" as const, canApprove: true, canReject: true, canRevise: true };
    const verdict = (step: string, text: string) => event({ id: `${step}-v`, event: "phase.finished", step, properties: { outcome: "completed", verdict: text } });
    const events = [...loopEvents(), verdict("security", "No must-fix findings"), verdict("ux", "Pass"), verdict("ui", "Pass with nits"), verdict("code", "Pass"), verdict("approver", "APPROVE")];
    const view = pageOf(status, events, { ...loopFeed, running: false });
    assert.equal(view.now, undefined);
    assert.equal(view.body.open, undefined);
    const verdicts = Object.fromEntries((view.decision?.verdicts ?? []).map((item) => [item.label, item.verdict]));
    assert.deepEqual(verdicts, { Approver: "APPROVE", Security: "No must-fix findings", UX: "Pass", UI: "Pass with nits", Code: "Pass" });
    assert.deepEqual([view.actions.approve, view.actions.reject, view.actions.revise], [true, true, true]);
  });

  it("puts the draft review, its findings and the pull request in the decision, escaped", () => {
    const view = pageOf(reviewDecisionJob(), []);
    const html = view.decision?.html ?? "";
    assert.equal(html.split("Draft review for &quot;SAMPLE-1&quot;?").length - 1, 1);
    assert.equal(html.split("Approving posts this draft").length - 1, 1);
    assert.match(html, /<h1>Draft review<\/h1>/);
    assert.match(html, /src\/auth\.ts:4/);
    assert.match(html, /<h3>blocking<\/h3>[\s\S]*<h3>warning<\/h3>/);
    assert.match(html, /<summary>Raw output<\/summary><pre class="text">/);
    assert.equal((html.match(/<pre/g) ?? []).length, 1);
    assert.match(html, /web#18/);
    assert.match(html, />abcdef1</);
    assert.match(html, /href="https:\/\/example\.com\/web\/pull\/18"/);
    assert.doesNotMatch(html, /title:|<script>/);
    assert.equal(view.actions.approve, true);
  });

  it("shows the failure and Retry for a failed job", () => {
    const status = { ...featureJob("build"), state: "failed" as const, steps: featureJob("build").steps.map((step) => (step.id === "build" ? { ...step, phase: "failed" as const } : step)) };
    const events = [
      event({ id: "b1", event: "phase.started", step: "build", properties: {}, ts: "2026-11-09T04:01:00.000Z" }),
      event({ id: "b2", event: "phase.finished", step: "build", properties: { outcome: "failed", detail: "npm test exited 1" }, ts: "2026-11-09T04:03:00.000Z" }),
      event({ id: "f1", event: "run.failed", properties: { class: "deterministic", fingerprint: FP, detail: "npm test exited 1" } }),
    ];
    const view = pageOf(status, events);
    assert.equal(view.now, undefined);
    assert.equal(view.failure?.tag, "deterministic · abcdef123456");
    assert.equal(view.failure?.step, "Build");
    assert.match(view.failure?.detailHtml ?? "", /npm test exited 1/);
    assert.equal(view.failure?.retry, true);
    assert.deepEqual([view.actions.retry, view.actions.remove], [true, true]);
  });

  it("shows no middle card and no gate or retry actions for a done job", () => {
    const view = pageOf(doneJob(), loopEvents());
    assert.deepEqual([view.decision, view.failure, view.now, view.body.open], [undefined, undefined, undefined, undefined]);
    assert.deepEqual([view.actions.approve, view.actions.reject, view.actions.revise, view.actions.retry, view.actions.stop], [false, false, false, false, false]);
    assert.equal(view.actions.remove, true);
    assert.equal(view.body.side.next, "Nothing. This job is finished.");
  });

  it("links the pull request in a new tab from the facts, and keeps the whole job id", () => {
    const id = "j20261126201609ec9c";
    const view = pageOf(doneJob({ jobId: id, state: "in-review", prNumber: 3100, prUrl: "https://example.test/pull/3100" }), loopEvents());
    assert.deepEqual(view.facts.pr, { href: "https://example.test/pull/3100", number: 3100 });
    assert.equal(view.jobId, id);
  });

  it("keeps a finished job's page to its outcome: no changes card, no stale failure, no row for a step that did no agent work", () => {
    const view = pageOf(doneJob(), loopEvents());
    assert.equal(view.body.side.files, undefined);
    assert.equal(view.body.side.facts.some((fact) => fact.label === "Failure"), false);
    assert.equal(view.body.steps.some((row) => row.id === "land"), false);
    assert.ok(view.progress?.outcome);
    assert.equal(view.reason, undefined);
  });

  it("lists a finished job's steps as time, cost and model", () => {
    const view = pageOf(
      doneJob({
        stepUsage: [
          { stepId: "spec", model: "claude-opus-5-5", modelSource: "session", rounds: [{ usd: 0.4, tokens: 1200 }], usd: 0.4, tokens: 1200 },
          { stepId: "build", model: "opus", modelSource: "workflow", rounds: [{ usd: undefined }], tokens: undefined },
        ],
      }),
      loopEvents(),
    );
    const row = (id: string) => view.body.steps.find((item) => item.id === id);
    assert.deepEqual([row("spec")?.time, row("spec")?.cost, row("spec")?.model], ["1m", "$0.40", "claude-opus-5-5"]);
    // A missing cost is said so, and a model that came from the workflow says it was configured.
    assert.deepEqual([row("build")?.cost, row("build")?.model], ["cost unknown", "opus (configured)"]);
    assert.equal(view.body.open, undefined);
  });

  it("keeps Run next, Hold, Release, Stop job, and Remove job for a queued job", () => {
    const queued = job({ jobId: "SAMPLE-1", state: "queued", queuePosition: 2 });
    const view = pageOf(queued, []);
    assert.deepEqual([view.actions.next, view.actions.hold, view.actions.release], [true, true, false]);
    assert.equal(pageOf({ ...queued, held: true }, []).actions.release, true);
  });
});

describe("stepFocus", () => {
  const all = (status: StepMark["status"] = "done"): StepMark[] =>
    ["build", "verify", "approve", "land"].map((id) => ({ id, label: id, status }));
  const focus = (extra: Partial<Parameters<typeof stepFocus>[0]>) =>
    stepFocus({ state: "done", workflow: "feature", inbox: false, steps: all(), ...extra });
  const outcome = (label: string, short = label) => ({ kind: "outcome", label, short });

  it("names a merged deliver=pr job with its pull request, never Land", () => {
    assert.deepEqual(focus({ deliver: "pr", prNumber: 88 }), outcome("Merged #88", "Merged"));
    assert.deepEqual(focus({ deliver: "pr" }), outcome("Merged"));
    assert.deepEqual(focus({ prUrl: "https://example.test/pr/1" }), outcome("Merged"));
  });

  it("names an in-review job's open pull request", () => {
    assert.deepEqual(focus({ state: "in-review", deliver: "pr", prNumber: 91 }), outcome("Pull request #91 open", "Pull request open"));
    assert.deepEqual(focus({ state: "in-review", deliver: "pr" }), outcome("Pull request open"));
  });

  it("names a done deliver=local job Landed locally", () => {
    assert.deepEqual(focus({ deliver: "local" }), outcome("Landed locally"));
    assert.deepEqual(focus({}), outcome("Landed locally"));
  });

  it("names a done investigation Findings approved, even in a deliver=pr repo", () => {
    assert.deepEqual(focus({ workflow: "investigation", deliver: "pr" }), outcome("Findings approved"));
  });

  it("words a done review job like its history line", () => {
    assert.deepEqual(focus({ workflow: "review", prNumber: 7, reviewUrl: "https://example.test/c" }), outcome("Comment posted"));
    assert.deepEqual(focus({ workflow: "review", prNumber: 7 }), outcome("Approved"));
  });

  it("names rejected and cancelled jobs, even with a step left running", () => {
    assert.deepEqual(focus({ state: "rejected" }), outcome("Rejected"));
    assert.deepEqual(focus({ state: "cancelled", steps: all("running") }), outcome("Cancelled"));
  });

  it("names an open gate Your decision", () => {
    const gated = all().map((step) => (step.id === "approve" || step.id === "land" ? { ...step, status: "pending" as const } : step));
    assert.deepEqual(focus({ state: "needs-human", steps: gated }), outcome("Your decision"));
    assert.deepEqual(focus({ state: "needs-human", inbox: true, steps: gated }), outcome("Your decision"));
  });

  it("names a running or failed step, as before", () => {
    const running = all().map((step, index) => ({ ...step, status: index === 0 ? ("done" as const) : index === 1 ? ("running" as const) : ("pending" as const) }));
    assert.deepEqual(focus({ state: "running", steps: running }), { kind: "step", step: running[1] });
    const failed = running.map((step) => (step.status === "running" ? { ...step, status: "failed" as const } : step));
    assert.deepEqual(focus({ state: "dead", steps: failed }), { kind: "step", step: failed[1] });
  });

  it("keeps the last done step for a queued or approved job", () => {
    const between = all().map((step, index) => (index < 2 ? step : { ...step, status: "pending" as const }));
    assert.deepEqual(focus({ state: "approved", steps: between }), { kind: "step", step: between[1] });
    assert.equal(focus({ state: "queued", steps: all("pending") }), undefined);
  });

  it("carries deliver from status into the view", () => {
    const view: JobView = projectJob(job({ jobId: "d1", state: "done", deliver: "pr", prNumber: 4 }), []);
    assert.equal(view.deliver, "pr");
  });
});

describe("job page outcome", () => {
  const now = Date.parse("2026-11-09T04:12:00.000Z");
  const outcomeOf = (status: StatusJobView) =>
    buildJobPageView(jobDetail({ job: status, events: [], maxFixRounds: 2 }), { running: false, cursor: "", events: [], raw: "" }, undefined, { stallTimeoutMs: 15 * 60 * 1000, now }).progress;
  const plan = workflowStepPlan("feature");

  for (const [state, extra, word] of [
    ["done", { prNumber: 88, deliver: "pr" }, "Merged #88"],
    ["rejected", {}, "Rejected"],
    ["cancelled", {}, "Cancelled"],
  ] as const) {
    it(`says ${word} under the progress row, with no current segment`, () => {
      const steps = plan.map((id, index) => ({ id, phase: state === "done" || index < 3 ? ("done" as const) : index === 3 ? ("current" as const) : ("pending" as const) }));
      const progress = outcomeOf(job({ jobId: "SAMPLE-1", state, steps, ...extra }));
      assert.equal(progress?.outcome, word);
      const pills = (progress?.groups ?? []).flatMap((group) => (group.kind === "pill" ? [group.pill] : group.kind === "parallel" ? group.pills : []));
      assert.equal(pills.some((pill) => pill.state === "current" || pill.state === "human"), false);
    });
  }

  it("adds no outcome line while a step runs", () => {
    const progress = outcomeOf(featureJob("build"));
    assert.equal(progress?.outcome, undefined);
    const pills = (progress?.groups ?? []).flatMap((group) => (group.kind === "pill" ? [group.pill] : group.kind === "parallel" ? group.pills : []));
    assert.ok(pills.some((pill) => pill.state === "current"));
  });
});
