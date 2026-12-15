import type { BoardDocument } from "./board-view.js";
import { formatDuration, progressSegments, shortSha, stepFocus, type FindingView, type JobView, type PhaseView, type PipelineColumn, type ReviewDeliverable, type StepFocus, type StepMark } from "./job-view.js";
import type { ActivityEvent } from "./activity.js";
import type { ArtifactEntry } from "./artifacts.js";
import type { PhaseNode } from "./phase-groups.js";
import { renderMarkdown } from "./markdown.js";

export interface BoardClock {
  stallTimeoutMs: number;
  now?: number;
}

/** The step page: one step of a job, `/jobs/<id>/steps/<step>`. */
/** Settings sections. `/settings/<id>` opens one in the React page, which keeps its own copy of this list. */
export const SETTINGS_SECTIONS = [
  { id: "repos", title: "Repos" },
  { id: "limits", title: "Limits and retries" },
  { id: "sandbox", title: "Sandbox" },
  { id: "triggers", title: "Triggers" },
  { id: "jira", title: "Jira" },
  { id: "workflows", title: "Local workflows and skills" },
  { id: "appearance", title: "Appearance" },
  { id: "file", title: "Edit the file" },
] as const;

type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export function isSettingsSection(value: string): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

export function allJobs(board: BoardDocument): JobView[] {
  return board.repos.flatMap((group) => group.jobs);
}

export function finishedAt(job: JobView): number {
  const at = Date.parse(job.latestEventAt ?? job.since ?? "");
  return Number.isFinite(at) ? at : 0;
}

/** Jobs in one column. Queued cards follow launch order, the same order `kiln queue` prints. */
export function inColumn<T extends JobView>(jobs: readonly T[], column: PipelineColumn): T[] {
  const rows = jobs.filter((job) => job.column === column);
  // Finished work reads newest first, so the latest outcome is the top card.
  if (column === "done") return rows.sort((left, right) => finishedAt(right) - finishedAt(left));
  if (column !== "queued") return rows;
  return rows.sort((left, right) => (left.queuePosition ?? Infinity) - (right.queuePosition ?? Infinity));
}

/** `feature` reads `Feature`. */
export function workflowLabel(workflow: string): string {
  return workflow ? workflow.charAt(0).toUpperCase() + workflow.slice(1) : workflow;
}

const REPO_TONES = 6;

/** A stable `--repo-N` color slot for a repo name, 1 to 6. */
export function repoTone(repo: string): number {
  let hash = 0;
  for (let index = 0; index < repo.length; index += 1) hash = (hash * 31 + repo.charCodeAt(index)) >>> 0;
  return (hash % REPO_TONES) + 1;
}

export function trackLabel(
  steps: readonly StepMark[],
  mode: "running" | "needs-you" | "needs-hand",
  failed: StepMark | undefined,
  focus: StepFocus | undefined,
): string {
  const total = steps.length;
  // With no step to name, the outcome says where the job is.
  const settled = focus?.kind === "outcome" ? focus.label : `All ${total} steps done`;
  if (failed) return `Failed at ${failed.label}`;
  if (steps.every((step) => step.status === "done" || step.status === "skipped")) return settled;
  const at = mode === "running" ? steps.findIndex((step) => step.status === "running") : -1;
  const index = at >= 0 ? at : steps.findIndex((step) => step.status !== "done" && step.status !== "skipped");
  const step = steps[index];
  return step ? `Step ${index + 1} of ${total}: ${step.label}` : settled;
}

const DECISION_SKIP: ReadonlySet<string> = new Set(["verify", "approver", "approve", "security", "ux", "ui", "code", "standards", "merge", "evidence"]);

/**
 * One sentence for a job that waits on the operator: a pull request that
 * conflicts or is ready to merge, or the step a gate asks about.
 */
export function needsYouSentence(job: Pick<JobView, "state" | "reason" | "prNumber" | "steps">): string {
  const base = /^Conflicts with ([^\s:,]+)/.exec(job.reason)?.[1];
  if (base && job.prNumber) return `Pull request #${job.prNumber} conflicts with ${base}`;
  if (job.state === "in-review") return job.prNumber ? `Pull request #${job.prNumber} is ready to merge` : job.reason;
  const decided = [...job.steps].reverse().find((step) => step.status === "done" && !DECISION_SKIP.has(step.id));
  return decided ? `Waiting for your decision on the ${decided.label.toLowerCase()}` : "Waiting for your decision";
}

/** The stepper's outcome (`Merged #88`, `Landed locally`, `Rejected`, `Cancelled`, ...) with its glyph. */
/** The Lucide icon the Pipeline draws for a finished job's outcome. */
export type OutcomeGlyph = "circle-x" | "ban" | "git-merge" | "circle-check";

export function doneOutcome(job: Parameters<typeof stepFocus>[0]): { label: string; glyph: OutcomeGlyph } {
  const focus = stepFocus(job);
  const label = focus?.kind === "outcome" ? focus.label : (focus?.step.label ?? "");
  if (job.state === "rejected") return { label, glyph: "circle-x" };
  if (job.state === "cancelled") return { label, glyph: "ban" };
  if (label.startsWith("Merged")) return { label, glyph: "git-merge" };
  return { label, glyph: "circle-check" };
}

/** The state as a person reads it. Only the one that is jargon changes: the rest already read plainly. */
export function stateWord(state: string): string {
  return state === "needs-human" ? "needs you" : state;
}

export function showReason(job: JobView): boolean {
  if (!job.ask) return true;
  const norm = (value: string) => value.replace(/^Gate:\s*/i, "").replace(/\s+/g, " ").trim().toLowerCase();
  const ask = norm(job.ask);
  const reason = norm(job.reason);
  return reason !== ask && !reason.endsWith(ask);
}

export function decisionBody(job: JobView): string {
  const ask = job.ask ? `<div class="ask prose">${renderMarkdown(job.ask.replace(/\s*##\s*Reason\s*$/, ""))}</div>` : "";
  const policy =
    job.workflow === "review" && job.canApprove
      ? `<p class="meta">Approving posts this draft as a pull request comment. Kiln does not approve the pull request or merge it.</p>`
      : "";
  return `${ask}${policy}${deliverableHtml(job)}`;
}

function deliverableHtml(job: JobView, skipPr = false): string {
  const deliverable = job.deliverable;
  if (!deliverable) return "";
  if (deliverable.kind === "review") return reviewHtml(job, deliverable, skipPr);
  const prose = deliverable.markdown ? `<div class="prose">${renderMarkdown(deliverable.markdown)}</div>` : "";
  const notes = deliverable.notes.length
    ? `<ul class="notes">${deliverable.notes.map((note) => `<li>${escapeHtml(note.replace(/(^|\s)#{1,6}\s+/g, "$1"))}</li>`).join("")}</ul>`
    : "";
  return `${prose}${notes}`;
}

function reviewHtml(job: JobView, review: ReviewDeliverable, skipPr = false): string {
  const link = skipPr ? "" : prLinkHtml(job.repo, review.prNumber ?? job.prNumber, review.prUrl ?? job.prUrl, review.headSha ?? job.headSha);
  const verdict = review.verdict ? `<p class="verdict">${escapeHtml(review.verdict)}</p>` : "";
  const prose = review.markdown ? `<div class="prose">${renderMarkdown(review.markdown)}</div>` : "";
  const raw = review.raw ? `<details class="raw"><summary>Raw output</summary><pre class="text">${escapeHtml(review.raw)}</pre></details>` : "";
  return `${link}${verdict}${prose}${findingsHtml(review.findings)}${raw}`;
}

function findingsHtml(findings: readonly FindingView[]): string {
  if (findings.length === 0) return `<p class="empty">No findings.</p>`;
  const groups: string[] = [];
  let severity = "";
  let items: string[] = [];
  const flush = () => {
    if (!severity) return;
    groups.push(`<section class="finding-group"><h3>${escapeHtml(severity)}</h3><ul>${items.join("")}</ul></section>`);
  };
  for (const finding of findings) {
    if (finding.severity !== severity) {
      flush();
      severity = finding.severity;
      items = [];
    }
    const loc =
      finding.file && finding.line !== undefined
        ? `<code>${escapeHtml(`${finding.file}:${finding.line}`)}</code>`
        : finding.file
          ? `<code>${escapeHtml(finding.file)}</code>`
          : "";
    items.push(`<li>${loc}<span>${escapeHtml(finding.comment)}</span></li>`);
  }
  flush();
  return `<div class="findings">${groups.join("")}</div>`;
}

function prLinkHtml(repo: string, number: number | undefined, url: string | undefined, sha: string | undefined): string {
  if (!number && !url && !sha) return "";
  const label = number ? `${repo}#${number}` : "pull request";
  const safe = url ? safeUrl(url) : undefined;
  const link = safe ? `<a href="${escapeHtml(safe)}">${escapeHtml(label)}</a>` : escapeHtml(label);
  const short = sha ? ` <code>${escapeHtml(shortSha(sha))}</code>` : "";
  return `<p class="pr-line">${link}${short}</p>`;
}

function logDisclosure(text: string): string {
  return `<details class="log"><summary>Log</summary><pre class="text">${escapeHtml(clipTail(text))}</pre></details>`;
}

function looksLikeLog(text: string): boolean {
  return /yak resume|worktree branch|suspended —/.test(text) || text.split("\n").length > 8;
}

function clipTail(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  const tail = lines.slice(-8);
  return tail.join("\n");
}

export function elapsed(since: string, clock: BoardClock): string {
  const ms = (clock.now ?? Date.now()) - Date.parse(since);
  return Number.isFinite(ms) && ms >= 0 ? formatDuration(ms) : "";
}

/** A step's look: done, failed, current (running), human (running and waiting on you), or upcoming. */
export function pillState(job: JobView, node: PhaseNode): "done" | "failed" | "current" | "human" | "upcoming" {
  if (node.status === "done" || node.status === "skipped") return "done";
  if (node.status === "failed") return "failed";
  if (node.status === "running" && !job.finished) return job.column === "needs-you" ? "human" : "current";
  return "upcoming";
}

export function currentStepLabel(job: JobView): string | undefined {
  return job.steps.find((step) => step.status === "running")?.label ?? job.phases.find((phase) => phase.status === "running")?.label ?? job.currentPhase;
}

export function commandText(event: ActivityEvent | undefined): string {
  if (!event) return "";
  return event.summary.replace(/^Ran\s+/, "");
}

export const VERDICT_STEPS = ["approver", "merge", "security", "ux", "ui", "code", "standards"] as const;

export function stepHref(job: JobView, stepId: string): string {
  return `/jobs/${encodeURIComponent(job.jobId)}/steps/${encodeURIComponent(stepId)}`;
}

/** Round, then running Nm, done in, failed after, or skipped. */
export function stepStateBits(phase: PhaseView, clock: BoardClock, open: boolean): string[] {
  const bits: string[] = [];
  if (phase.iteration !== undefined) bits.push(`round ${phase.iteration}`);
  if (open && phase.startedAt) {
    const ms = (clock.now ?? Date.now()) - Date.parse(phase.startedAt);
    bits.push(Number.isFinite(ms) && ms >= 0 ? `running ${formatDuration(ms)}` : "running");
  } else if (open) {
    bits.push("running");
  } else if (phase.status === "failed") {
    bits.push(phase.durationMs !== undefined ? `failed after ${formatDuration(phase.durationMs)}` : "failed");
  } else if (phase.status === "skipped") {
    bits.push("skipped");
  } else if (phase.durationMs !== undefined) {
    bits.push(`done in ${formatDuration(phase.durationMs)}`);
  }
  return bits;
}

/** How long a step took, or how it ended. Empty before it has a duration. */
export function stepTimeText(phase: PhaseView): string {
  if (phase.status === "skipped") return "skipped";
  if (phase.durationMs === undefined) return phase.status === "failed" ? "failed" : "";
  return phase.status === "failed" ? `failed after ${formatDuration(phase.durationMs)}` : formatDuration(phase.durationMs);
}

/** The step has a usage entry: it is an agent step that has run. */
export function hasUsage(phase: PhaseView): boolean {
  return phase.status !== "pending" && (phase.model !== undefined || phase.costUsd !== undefined || phase.tokens !== undefined);
}

export const REVIEW_IDS = ["security", "ux", "ui", "code", "standards", "approver"] as const;

export function nextSentence(job: JobView): string {
  if (job.finished) return "Nothing. This job is finished.";
  const left = progressSegments(job).filter((segment) => segment.status === "pending").map((segment) => segment.label);
  if (left.length === 0) return "No steps left after this one.";
  return `${left.join(", then ")}.`;
}

/** The label a step shows in the step track, else the artifact's name made readable. */
export function artifactLabel(job: JobView, entry: ArtifactEntry): string {
  if (entry.kind === "ask") return "The ask";
  const step = job.steps.find((item) => item.id === entry.stepId) ?? job.phases.find((item) => item.id === entry.stepId);
  if (step?.label) return step.label;
  const name = entry.stepId.replace(/[-_]+/g, " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** What went wrong in a round, in a few words: `Verify failed and Code asked for changes`, else `All passed`. */
export function roundRollup(job: JobView, entries: readonly ArtifactEntry[]): { text: string; tone: string } {
  const bad = entries.filter((entry) => entry.tone === "bad").map((entry) => `${artifactLabel(job, entry)} failed`);
  const warn = entries.filter((entry) => entry.tone === "warn").map((entry) => `${artifactLabel(job, entry)} asked for changes`);
  const issues = [...bad, ...warn];
  if (issues.length > 0) return { text: issues.slice(0, 2).join(" and ") + (issues.length > 2 ? " and more" : ""), tone: bad.length > 0 ? "bad" : "warn" };
  if (entries.some((entry) => entry.tone === "pass")) return { text: "All passed", tone: "pass" };
  return { text: "", tone: "neutral" };
}

export const MERGE_WORDS = { MERGEABLE: "Mergeable", CONFLICTING: "Conflicts with base", UNKNOWN: "Checking" } as const;

export const REVIEW_WORDS: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
};

export function phaseDetailHtml(detail: string): string {
  if (looksLikeLog(detail)) return logDisclosure(detail);
  if (detail.includes("\n") || detail.length > 280) return `<div class="prose">${renderMarkdown(detail)}</div>`;
  return `<p>${escapeHtml(detail)}</p>`;
}

export function safeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return url;
  } catch {
    return undefined;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
