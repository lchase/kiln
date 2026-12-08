import type { ActivityEvent, ActivityFeed } from "./activity.js";
import type { JobDetail } from "./board-view.js";
import { buildJobFacts, type JobFacts } from "./job-page-view.js";
import { formatDuration, formatStepUsage, isReviewStep, runningPhaseId, stateTone, startedPhaseIds, stepAgent, type StepMark } from "./job-view.js";
import { renderMarkdown } from "./markdown.js";
import { elapsed, hasUsage, stateWord, stepHref, stepStateBits, type BoardClock } from "./view-helpers.js";
import type { StepRead } from "./step-result.js";

/** One step in the step page's left list. Only a step that has started links. */
export interface StepNavRow {
  id: string;
  label: string;
  state: "done" | "running" | "failed" | "skipped" | "pending";
  note: string;
  href?: string;
  current: boolean;
}

export type StepNavItem = ({ kind: "step" } & StepNavRow) | { kind: "group"; label: string; rows: StepNavRow[] };

/** What one step produced. Prose is markdown the server rendered and escaped. */
export type StepResultView =
  | { kind: "none" }
  | { kind: "spec"; sections: { heading: string; html: string }[] }
  | { kind: "build"; status: string; sections: { heading: string; html: string }[] }
  | { kind: "verify"; outcome: string; tail: string }
  | { kind: "review"; verdict: string; sections: { heading: string; html: string }[] }
  | { kind: "evidence"; sections: { heading: string; html: string }[] }
  | { kind: "approver"; decision: string; sections: { heading: string; html: string }[] };

export interface StepPageView {
  jobId: string;
  title: string;
  state: string;
  stateWord: string;
  tone: string;
  held: boolean;
  facts: JobFacts;
  step: { id: string; label: string; bits: string[]; who: string; commands: number; files: number; running: boolean };
  nav: StepNavItem[];
  changesCount: number;
  hasLog: boolean;
  events: { at: string; kind: string; summary: string; detail?: string }[];
  result: StepResultView;
}

function editedFiles(events: readonly ActivityEvent[]): number {
  const paths = new Set<string>();
  for (const event of events) {
    if (event.kind !== "edit") continue;
    paths.add(event.summary.replace(/^\S+\s+/, "").replace(/\s+\+\d+\s+-\d+$/, ""));
  }
  return paths.size;
}

const section = (heading: string, text: string) => ({ heading, html: text.trim() ? renderMarkdown(text) : "" });

function resultOf(result: StepRead["result"]): StepResultView {
  switch (result.kind) {
    case "spec":
      return { kind: "spec", sections: [section("Goal", result.goal), section("Design", result.design), section("Acceptance", result.acceptance)] };
    case "build":
      return { kind: "build", status: result.status, sections: [section("Summary", result.summary)] };
    case "verify":
      return {
        kind: "verify",
        outcome: result.exitCode === null ? "killed, no exit code" : result.exitCode === 0 ? "passed, exit 0" : `failed, exit ${result.exitCode}`,
        tail: result.tail,
      };
    case "review":
      return { kind: "review", verdict: result.verdict, sections: [section("Findings", result.findings)] };
    case "evidence":
      return { kind: "evidence", sections: [section("Claims", result.markdown)] };
    case "approver":
      return { kind: "approver", decision: result.decision, sections: [section("Reason", result.reason)] };
    default:
      return { kind: "none" };
  }
}

/** `/jobs/<id>/steps/<step>` as JSON: the job header, the step list as navigation, and the selected step. */
export function buildStepPageView(detail: JobDetail, feed: ActivityFeed, stepId: string, read: StepRead, clock: BoardClock): StepPageView {
  const job = detail.job;
  const started = startedPhaseIds(job, feed);
  const runningId = runningPhaseId(job, feed);
  const phase = job.phases.find((item) => item.id === stepId);
  const label = phase?.label ?? job.steps.find((item) => item.id === stepId)?.label ?? stepId;
  const events = feed.events.filter((event) => event.phase === stepId);
  const running = stepId === runningId;
  const agent = stepAgent(stepId) ?? read.stepKind;
  // The observed model and the step's cost once it has run. Before that, the workflow's model.
  const who = [agent, phase && hasUsage(phase) ? formatStepUsage(phase) : read.model].filter(Boolean).join(", ");
  const row = (mark: StepMark): StepNavRow => {
    const markPhase = job.phases.find((item) => item.id === mark.id);
    const state = mark.id === runningId ? "running" : mark.status;
    const note =
      state === "failed"
        ? "failed"
        : state === "skipped"
          ? "skipped"
          : state === "running" && markPhase?.startedAt
            ? elapsed(markPhase.startedAt, clock)
            : markPhase?.durationMs !== undefined
              ? formatDuration(markPhase.durationMs)
              : "";
    return { id: mark.id, label: mark.label, state, note, ...(started.has(mark.id) ? { href: stepHref(job, mark.id) } : {}), current: mark.id === stepId };
  };
  const nav: StepNavItem[] = [];
  for (let index = 0; index < job.steps.length; ) {
    const mark = job.steps[index] as StepMark;
    if (!isReviewStep(mark.id)) {
      nav.push({ kind: "step", ...row(mark) });
      index += 1;
      continue;
    }
    const rows: StepNavRow[] = [];
    while (index < job.steps.length && isReviewStep(job.steps[index]?.id ?? "")) {
      rows.push(row(job.steps[index] as StepMark));
      index += 1;
    }
    nav.push({ kind: "group", label: "Reviews", rows });
  }
  return {
    jobId: job.jobId,
    title: job.title,
    state: job.state,
    stateWord: stateWord(job.state),
    tone: stateTone(job.state),
    held: job.held,
    facts: buildJobFacts(job),
    step: {
      id: stepId,
      label,
      bits: phase ? stepStateBits(phase, clock, running) : [],
      who,
      commands: events.filter((event) => event.kind === "command").length,
      files: editedFiles(events),
      running: running && feed.running,
    },
    nav,
    changesCount: detail.changes.files?.length ?? 0,
    hasLog: Boolean(job.log),
    events: events.map((event) => ({ at: event.at, kind: event.kind, summary: event.summary, ...(event.detail ? { detail: event.detail } : {}) })),
    result: resultOf(read.result),
  };
}
