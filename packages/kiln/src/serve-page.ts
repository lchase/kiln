import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "./paths.js";
import type { AttentionView } from "./attention.js";
import {
  buildBoard,
  type BoardDocument,
  type BoardJob,
  type DayReport,
  type StatsDocument,
} from "./board-view.js";
import {
  COLUMN_LABEL,
  PIPELINE_COLUMNS,
  QUIET_AFTER_MS,
  activityLiveness,
  formatCost,
  formatDuration,
  formatClock,
  formatDay,
  formatLocal,
  formatRelative,
  progressSegments,
  shortSha,
  stateTone,
  stepFocus,
  type ActivityRead,
  type FindingView,
  type JobView,
  type PhaseView,
  type PipelineColumn,
  type ReviewDeliverable,
  type StepFocus,
  type StepMark,
} from "./job-view.js";
import type { ActivityEvent } from "./activity.js";
import type { ArtifactEntry } from "./artifacts.js";
import type { PhaseNode } from "./phase-groups.js";
import { icon, type IconName } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { kilnVersion } from "./project.js";
import type { StatusJobView } from "./report.js";
import { formatSpend, type SpendSnapshot } from "./rails.js";
import { DEFAULT_STALL_TIMEOUT_MS } from "./schemas.js";
import { DEFAULT_BOARD_THEME, type BoardThemeId } from "./theme.js";
import type { TriggerRow } from "./triggers.js";
import { listWorkflowNames } from "./workflow.js";

export interface ServeRepoOption {
  name: string;
  path: string;
  /** False when `repos.<name>.test` is missing or blank. Omit when the page does not know. */
  hasTest?: boolean;
}

export type AppSection = "pipeline" | "inbox" | "repos" | "history" | "stats" | "report" | "job" | "triggers";

export interface ServePageOptions {
  csrf: string;
  repos: ServeRepoOption[];
  workflows: string[];
  /** Workflows whose verify step runs the repo test command. */
  workflowsNeedingTest?: string[];
  configError?: string;
  paused?: boolean;
  spend?: SpendSnapshot;
  /** Which list `renderConsole` draws. The serve shell passes this through `renderApp`. */
  section?: "pipeline" | "repos" | "history";
  repo?: string;
  /** Board palette. Missing uses Kiln. */
  theme?: BoardThemeId;
  /** Stall clock. Missing uses the config default. Screenshots and tests pass a fixed `now`. */
  stallTimeoutMs?: number;
  now?: number;
}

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

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export function isSettingsSection(value: string): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

export interface AppModel {
  css: string;
  section: AppSection;
  board: BoardDocument;
  attention: AttentionView;
  page?: ServePageOptions;
  repo?: string;
  stats?: StatsDocument;
  report?: DayReport;
  triggers?: TriggerRow[];
}

const LIVE_SCRIPT = readFileSync(join(packageRoot(), "assets", "serve.js"), "utf8");

/** Sidebar `.logo` tile: `--logo` 28px, `--radius-md` 4px, glyph `--icon` 16px. */
const FAVICON_BADGE = 28;
const FAVICON_RADIUS = 4;
const FAVICON_GLYPH = 16;

/** Kiln mark in the sidebar brand. `place` positions that same SVG inside the favicon badge. */
function kilnMark(stroke: string, place = ""): string {
  return `<svg ${place}xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12V6l5-3 5 3v6l-5 3-5-3z"/><path d="M3 6l5 3 5-3M8 9v6"/></svg>`;
}

function boardStylesheet(): string {
  return readFileSync(join(packageRoot(), "assets", "serve.css"), "utf8");
}

function themeBlock(css: string, theme: string): string {
  const start = css.indexOf(`/* theme:${theme} */`);
  if (start === -1) return "";
  const end = css.indexOf("/* theme:end */", start);
  return end === -1 ? "" : css.slice(start, end);
}

function declaredColor(block: string, name: string): string | undefined {
  const match = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{3,8})\\s*;`));
  return match?.[1];
}

/** Accent and glyph colors from the theme block in `serve.css`. No palette of our own. */
function themeAccent(css: string, theme: BoardThemeId): { fill: string; stroke: string } {
  const source = css.includes("/* theme:") ? css : boardStylesheet();
  const block =
    themeBlock(source, theme) ||
    themeBlock(source, DEFAULT_BOARD_THEME) ||
    themeBlock(boardStylesheet(), DEFAULT_BOARD_THEME);
  const fill = declaredColor(block, "--primary");
  const stroke = declaredColor(block, "--on-primary");
  if (!fill || !stroke) throw new Error(`Board theme ${theme} has no accent color.`);
  return { fill, stroke };
}

function faviconSvg(fill: string, stroke: string): string {
  const offset = (FAVICON_BADGE - FAVICON_GLYPH) / 2;
  const glyph = kilnMark(stroke, `x="${offset}" y="${offset}" width="${FAVICON_GLYPH}" height="${FAVICON_GLYPH}" `);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${FAVICON_BADGE} ${FAVICON_BADGE}"><rect width="${FAVICON_BADGE}" height="${FAVICON_BADGE}" rx="${FAVICON_RADIUS}" fill="${fill}"/>${glyph}</svg>`;
}

function faviconLink(css: string, theme: BoardThemeId): string {
  const accent = themeAccent(css, theme);
  return `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(faviconSvg(accent.fill, accent.stroke))}">`;
}

/** The tab icon for the React shell: the same badge the old pages draw, in the theme's accent. */
export function shellFaviconLink(theme: BoardThemeId): string {
  return faviconLink(boardStylesheet(), theme);
}

/** The tab icon href for a theme, for the React Settings page to swap in when the theme changes. */
export function shellFaviconHref(theme: BoardThemeId): string {
  const accent = themeAccent(boardStylesheet(), theme);
  return `data:image/svg+xml,${encodeURIComponent(faviconSvg(accent.fill, accent.stroke))}`;
}

export function renderConsole(css: string, attention: AttentionView, page?: ServePageOptions): string {
  const jobs = [...attention.needsYou, ...attention.inFlight, ...attention.doneRecently].map((item) => item.job);
  const board = buildBoard(jobs, []);
  const section = page?.section ?? "pipeline";
  return renderApp({ css, section, board, attention, ...(page ? { page, ...(page.repo ? { repo: page.repo } : {}) } : {}) });
}

/** The keyboard shortcuts `serve.js` handles. Keep the two lists in step. */
const SHORTCUTS_PANEL = `<aside class="shortcuts" id="shortcuts" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" hidden>
<header><h2>Keyboard shortcuts</h2><button type="button" class="btn" id="close-shortcuts">Close</button></header>
<dl>
<div><dt><kbd>j</kbd> <kbd>k</kbd></dt><dd>Next or previous job</dd></div>
<div><dt><kbd>Enter</kbd></dt><dd>Open the focused job</dd></div>
<div><dt><kbd>/</kbd></dt><dd>Filter jobs on History and By repo</dd></div>
<div><dt><kbd>g</kbd> <kbd>p</kbd></dt><dd>Go to Pipeline</dd></div>
<div><dt><kbd>g</kbd> <kbd>i</kbd></dt><dd>Go to Inbox</dd></div>
<div><dt><kbd>g</kbd> <kbd>r</kbd></dt><dd>Go to By repo</dd></div>
<div><dt><kbd>g</kbd> <kbd>h</kbd></dt><dd>Go to History</dd></div>
<div><dt><kbd>g</kbd> <kbd>t</kbd></dt><dd>Go to Triggers</dd></div>
<div><dt><kbd>g</kbd> <kbd>s</kbd></dt><dd>Go to Settings</dd></div>
<div><dt><kbd>[</kbd></dt><dd>Collapse or expand the sidebar</dd></div>
<div><dt><kbd>?</kbd></dt><dd>Show or hide this list</dd></div>
<div><dt><kbd>Esc</kbd></dt><dd>Close this list or clear the filter</dd></div>
</dl>
</aside>`;

export function renderApp(model: AppModel): string {
  const page = model.page ?? { csrf: "", repos: [], workflows: listWorkflowNames() };
  const paused = page.paused === true;
  const versionText = kilnVersion();
  const version = versionText && versionText !== "unknown" ? `<span class="ver">v${escapeHtml(versionText)}</span>` : "";
  const spend = page.spend ? `<span class="spend" id="spend">${escapeHtml(formatSpend(page.spend))}</span>` : `<span class="spend" id="spend"></span>`;
  const capNote = page.spend?.blocked ? `<span class="cap" id="cap-note">cap hit</span>` : `<span class="cap" id="cap-note" hidden>cap hit</span>`;
  const body = `<div class="shell">
<aside class="nav" aria-label="Kiln">
<div class="brand"><span class="logo" aria-hidden="true">${kilnMark("currentColor")}</span><div class="brand-text"><h1>Kiln</h1>${version}</div><button type="button" class="nav-toggle" id="nav-toggle" aria-expanded="true" aria-label="Collapse sidebar" title="Collapse sidebar ([)">${icon("panel-left-close", "icon nav-toggle-close")}${icon("panel-left-open", "icon nav-toggle-open")}</button></div>
<div class="nav-scroll">
${navHtml(model)}
<button class="add" type="button" id="add-job" title="Add job">${icon("plus", "icon add-icon")}<span class="add-text">Add job</span></button>
</div>
<footer class="side-foot">
<div class="runstate" id="runstate">
<span class="live-dot${paused ? " paused" : ""}" id="run-dot" aria-hidden="true"></span>
<span id="run-label">${paused ? "Paused" : "Running"}</span>
<form method="post" action="${paused ? "/api/resume" : "/api/pause"}" class="pause" id="pause-form"><input type="hidden" name="csrf" value="${escapeHtml(page.csrf)}"><button type="submit" id="pause-toggle" aria-pressed="${paused ? "true" : "false"}">${icon("pause", "icon icon-pause")}${icon("play", "icon icon-play")}<span id="pause-label">${paused ? "Resume" : "Pause"}</span></button></form>
</div>
<p class="spend-row">${spend}${capNote}</p>
<div class="notify">
<button class="tool-link" type="button" id="notify" data-state="ask" aria-pressed="false">${icon("bell", "icon icon-bell")}${icon("bell-off", "icon icon-bell-off")}<span id="notify-label">Notify me</span></button>
<p class="notify-note" id="notify-note" hidden></p>
</div>
<button class="tool-link" type="button" id="show-shortcuts"><span class="kbd" aria-hidden="true">?</span><span class="tool-text">Shortcuts</span></button>
</footer>
</aside>
<div class="workspace">
${mainHtml(model, page)}
</div>
</div>
<div class="scrim" data-close></div>
<aside class="drawer" id="drawer" role="dialog" aria-modal="true" aria-label="Add job">
${intakeSheet(page, model.attention)}
</aside>
${SHORTCUTS_PANEL}`;
  return document({
    css: model.css,
    title: tabTitle(model.board.inboxCount),
    needsYou: model.attention.needsYouCount,
    revision: model.attention.revision,
    csrf: page.csrf,
    section: model.section,
    theme: page.theme ?? DEFAULT_BOARD_THEME,
    stallTimeoutMs: page.stallTimeoutMs,
    live: true,
    body,
  });
}

export function renderMessagePage(
  css: string,
  title: string,
  message: string,
  theme: BoardThemeId = DEFAULT_BOARD_THEME,
): string {
  return document({
    css,
    title,
    needsYou: 0,
    revision: "",
    section: "job",
    theme,
    live: false,
    body: `${BACK_LINK}
<div class="page"><h1>${escapeHtml(title)}</h1>
<p class="empty">${escapeHtml(message)}</p></div>`,
  });
}

function navHtml(model: AppModel): string {
  const board = model.board;
  const item = (href: string, id: string, label: string, section: AppSection | "settings", glyph: IconName, badge?: number) => {
    const current = model.section === section ? ` aria-current="page"` : "";
    const count = badge !== undefined && badge > 0 ? `<span class="badge">${badge}</span>` : "";
    const extra = id === "open-settings" ? ` id="open-settings"` : "";
    return `<a class="nav-link" href="${href}" title="${escapeHtml(label)}"${current}${extra}><span class="nav-label">${icon(glyph)}<span class="nav-text">${escapeHtml(label)}</span></span>${count}</a>`;
  };
  const repos = board.repos
    .map((group) => {
      const current = model.section === "repos" && model.repo === group.repo ? ` aria-current="page"` : "";
      return `<a class="nav-sub" href="/repos/${encodeURIComponent(group.repo)}" title="${escapeHtml(group.repo)}"${current}>${escapeHtml(group.repo)}<span class="badge">${group.jobs.length}</span></a>`;
    })
    .join("");
  return `<nav class="side" aria-label="Sections">
${item("/", "pipeline", "Pipeline", "pipeline", "pipeline")}
${item("/inbox", "inbox", "Inbox", "inbox", "hand", board.inboxCount + board.handCount)}
${item("/repos", "repos", "By repo", "repos", "repos")}
${repos}
${item("/history", "history", "History", "history", "history", board.history.length)}
${item("/stats", "stats", "Stats", "stats", "stats")}
${item("/report", "report", "Today", "report", "today")}
${item("/triggers", "triggers", "Triggers", "triggers", "triggers")}
${item("/settings", "open-settings", "Settings", "settings", "settings")}
</nav>`;
}

function mainHtml(model: AppModel, page: ServePageOptions): string {
  const error = `<p class="meta config-error" id="config-error" role="status"${page.configError ? "" : " hidden"}>${escapeHtml(page.configError ?? "")}</p>`;
  if (model.section === "stats" && model.stats) {
    return `${error}<main class="main">${statsHtml(model.stats)}</main>`;
  }
  if (model.section === "report" && model.report) {
    return `${error}<main class="main">${reportHtml(model.report)}</main>`;
  }
  if (model.section === "triggers") {
    return `${error}<main class="main">${triggersHtml(model.triggers ?? [])}</main>`;
  }
  return `${error}<main class="main">${listHtml(model, page.csrf, clockOf(page))}</main>`;
}

function clockOf(page: ServePageOptions): BoardClock {
  return {
    stallTimeoutMs: page.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
    ...(page.now !== undefined ? { now: page.now } : {}),
  };
}

function triggersHtml(rows: readonly TriggerRow[]): string {
  const body =
    rows.length === 0
      ? `<p class="empty">No triggers.</p>`
      : rows.map((row) => triggerCard(row)).join("\n");
  return `<header class="list-head"><h2>Triggers</h2><p class="meta">The clock, Jira, and pull request activity can start work. A review is posted only after you approve it. Kiln does not approve or merge. <a href="/settings/triggers">Edit triggers in Settings.</a></p></header>${body}`;
}

/** Plain words for the trigger events on the Triggers page. The raw event name and dedupe key stay in the row's tooltip. */
const TRIGGER_EVENT_LABEL: Record<string, string> = {
  "trigger.fired": "Fired",
  "trigger.routed": "Routed",
  "trigger.failed": "Failed",
  "trigger.skipped": "Skipped",
};

/** "0 * * * *" reads as "every hour"; any cron this does not recognise is shown as written. */
export function cronPhrase(cron: string): string {
  if (/^0 \* \* \* \*$/.test(cron)) return "every hour";
  const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
  if (minutes) return `every ${minutes[1]} minutes`;
  return cron;
}

/** Browser tab title: the count only shows when something needs the user. */
export function tabTitle(count: number): string {
  return count > 0 ? `(${count}) Kiln` : "Kiln";
}

function triggerCard(row: TriggerRow): string {
  const on = row.enabled;
  const bits = [row.kind, row.kind === "schedule" ? cronPhrase(row.schedule) : row.schedule, on ? "enabled" : "disabled"];
  if (row.label) bits.push(`label ${row.label}`);
  if (row.maxNew !== undefined) bits.push(`${row.maxNew} new/fire`);
  if (row.maxQueued !== undefined) bits.push(`${row.maxQueued} queued or running`);
  if (row.repoLabels && row.repoLabels.length > 0) {
    bits.push(row.repoLabels.map((item) => `${item.repo} label ${item.label}`).join(", "));
  }
  const next = row.nextFire ? `<p class="meta">next <time datetime="${escapeHtml(row.nextFire)}" data-time>${escapeHtml(row.nextFire)}</time></p>` : "";
  const last = row.lastFire ? `<p class="meta">last fire <time datetime="${escapeHtml(row.lastFire)}" data-time>${escapeHtml(row.lastFire)}</time></p>` : `<p class="meta">last fire none</p>`;
  const error = row.lastError
    ? `<p class="err">last error${row.lastErrorAt ? ` <time datetime="${escapeHtml(row.lastErrorAt)}" data-time>${escapeHtml(row.lastErrorAt)}</time>` : ""}: ${escapeHtml(row.lastError)}</p>`
    : "";
  const recent =
    row.recent.length === 0
      ? `<p class="empty">No routed events yet.</p>`
      : `<ul class="recent">${row.recent
          .map(
            (item) =>
              `<li title="${escapeHtml(item.summary)}"><time datetime="${escapeHtml(item.ts)}" data-time>${escapeHtml(item.ts)}</time> <span class="ev">${escapeHtml(TRIGGER_EVENT_LABEL[item.event] ?? item.event)}</span>${item.event === "trigger.fired" ? "" : ` ${escapeHtml(item.summary)}`}</li>`,
          )
          .join("")}</ul>`;
  return `<article class="trigger" id="trigger-${escapeHtml(row.id)}">
<h3>${escapeHtml(row.id)}</h3>
<p class="meta">${escapeHtml(bits.join(" · "))}</p>
${next}${last}${error}
${recent}
</article>`;
}

export function allJobs(board: BoardDocument): JobView[] {
  return board.repos.flatMap((group) => group.jobs);
}

/** The filter box on the job lists. `serve.js` hides rows whose text does not match, and `/` focuses it. */
const JOB_FILTER = `<input type="search" id="job-filter" class="job-filter" placeholder="Filter jobs (press /)" aria-label="Filter jobs" autocomplete="off" spellcheck="false">`;

/** Where the cleanup buttons report. `serve.js` fills it, and fills it again after the page reloads. */
const BULK_STATUS = `<p class="meta bulk-status" id="bulk-status" role="status"></p>`;

/** The filter box and the Remove finished button for the job lists. `serve.js` shows the button when it applies. */
const LIST_TOOLS = `${JOB_FILTER}<div class="bulk"><button type="button" class="btn" id="remove-finished" hidden></button>${BULK_STATUS}</div>`;

function listHtml(model: AppModel, csrf: string, clock: BoardClock): string {
  const board = model.board;
  if (model.section === "history") {
    return `<header class="list-head"><h2>History</h2>${LIST_TOOLS}</header>${jobList(board.history, "history", "No finished jobs.", csrf, clock)}`;
  }
  const groups = model.repo ? board.repos.filter((group) => group.repo === model.repo) : board.repos;
  if (groups.length === 0) return `<header class="list-head"><h2>Jobs by repo</h2></header><p class="empty">No jobs.</p>`;
  const heading = model.repo ? escapeHtml(model.repo) : "Jobs by repo";
  return `<header class="list-head"><h2>${heading}</h2>${LIST_TOOLS}</header>${groups
    .map((group) => {
      const label = model.repo ? "" : `<h3>${escapeHtml(group.repo)}</h3>`;
      return `<section class="repo-block">${label}${groupedJobs(group.jobs, "repos", csrf, clock)}</section>`;
    })
    .join("")}`;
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

function heldChip(job: JobView): string {
  return job.held ? `<span class="chip">Held</span>` : "";
}







/**
 * The needs-you action. A pull request waiting to merge has nothing to review in Kiln, so it opens the PR;
 * every other job opens its page, where Approve, Reject, and Revise live.
 */
export function needsYouAction(job: Pick<JobView, "state" | "prUrl" | "prNumber" | "jobId">, cls: string): string {
  const url = job.state === "in-review" && job.prUrl ? safeUrl(job.prUrl) : undefined;
  if (url) return `<a class="${cls}" href="${escapeHtml(url)}" target="_blank" rel="noopener">${job.prNumber ? `Open PR #${job.prNumber}` : "Open PR"}${icon("external-link")}</a>`;
  return `<a class="${cls}" href="/jobs/${encodeURIComponent(job.jobId)}">Review</a>`;
}











/** `feature` reads `Feature`. */
export function workflowLabel(workflow: string): string {
  return workflow ? workflow.charAt(0).toUpperCase() + workflow.slice(1) : workflow;
}

export const REPO_TONES = 6;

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
export function doneOutcome(job: Parameters<typeof stepFocus>[0]): { label: string; glyph: IconName } {
  const focus = stepFocus(job);
  const label = focus?.kind === "outcome" ? focus.label : (focus?.step.label ?? "");
  if (job.state === "rejected") return { label, glyph: "circle-x" };
  if (job.state === "cancelled") return { label, glyph: "ban" };
  if (label.startsWith("Merged")) return { label, glyph: "git-merge" };
  return { label, glyph: "circle-check" };
}

function groupedJobs(jobs: readonly JobView[], section: "repos" | "history", csrf: string, clock: BoardClock): string {
  const blocks = PIPELINE_COLUMNS.flatMap((column) => {
    const rows = inColumn(jobs, column);
    if (rows.length === 0) return [];
    const cards = rows.map((job) => jobRow(job, section, csrf, clock)).join("\n");
    return [
      `<section class="state-group"><div class="jobs"><h3>${escapeHtml(COLUMN_LABEL[column])}<span class="badge">${rows.length}</span></h3>\n${cards}</div></section>`,
    ];
  });
  return blocks.length === 0 ? `<p class="empty">No jobs.</p>` : blocks.join("");
}

function jobList(
  jobs: readonly BoardJob[],
  section: "repos" | "history",
  empty: string,
  csrf: string,
  clock: BoardClock,
): string {
  if (jobs.length === 0) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<div class="jobs">${jobs.map((job) => jobRow(job, section, csrf, clock)).join("\n")}</div>`;
}

function jobRow(job: BoardJob, section: "repos" | "history", csrf: string, clock: BoardClock): string {
  const id = encodeURIComponent(job.jobId);
  const classes = ["job"];
  if (job.scheduledRetry) classes.push("retrying");
  const repo = section === "repos" ? "" : `<span class="meta">${escapeHtml(job.repo)}</span>`;
  const sandbox = job.sandboxed ? `<span class="meta">sandbox</span>` : "";
  const pr = section === "repos" && job.state === "in-review" ? `<span class="meta">PR review</span>` : "";
  const retrying =
    job.scheduledRetry && job.nextRetryAt
      ? `<div class="meta">retrying <time datetime="${escapeHtml(job.nextRetryAt)}" data-time="clock">${escapeHtml(formatRelative(job.nextRetryAt))}</time>${job.attemptLine ? ` · ${escapeHtml(job.attemptLine)}` : ""}</div>`
      : "";
  // The step list already ends in the outcome ("Merged #109"), so a finished row that draws it does not say it again
  // in a reason line, a history line, and an inline log. A local landing keeps its history line: it names the branch.
  const settled = job.finished && job.steps.length > 0 && stepFocus(job)?.kind === "outcome";
  const history = job.historyLine && (!settled || /^landed locally · /.test(job.historyLine)) ? `<div class="meta">${escapeHtml(job.historyLine)}</div>` : "";
  const unsafe = job.prUrl && !safeUrl(job.prUrl) ? `<div class="branch">${escapeHtml(job.prUrl)}</div>` : "";
  const deps = dependsHtml(job);
  const reason = settled ? "" : `<p class="reason">${escapeHtml(job.reason)}</p>`;
  const fix = launchFixHtml(job);
  const feedback = feedbackHtml(job);
  const tail = job.logTail && !job.finished ? logDisclosure(job.logTail) : "";
  const notes = visibleNotes(job);
  const unseen = `<p class="unseen" data-unseen-for="${escapeHtml(job.jobId)}" hidden></p>`;
  const links = fileLinks(job);
  const age = job.since ? timeHtml(job.since, "rel") : "";
  const cost = formatCost(job.costUsd);
  return `<article class="${classes.join(" ")}" id="job-${escapeHtml(job.jobId)}" data-job="${escapeHtml(job.jobId)}" data-state="${escapeHtml(job.state)}" data-repo="${escapeHtml(job.repo)}" data-workflow="${escapeHtml(job.workflow)}" data-deps="${escapeHtml(job.dependsOn.map((dep) => dep.jobId).join(" "))}"${job.canRemove ? ` data-removable="true"` : ""}${activityAttrs(job)}${job.latestEventAt ? ` data-latest="${escapeHtml(job.latestEventAt)}"` : ""}>
<div class="job-main">
<div class="job-top"><a class="job-title" href="/jobs/${id}">${escapeHtml(job.title)}</a></div>
<div class="job-meta"><span class="num">${escapeHtml(job.jobId)}</span>${repo}<span class="chip ${stateTone(job.state)}">${escapeHtml(stateWord(job.state))}</span>${heldChip(job)}<span class="chip">${escapeHtml(job.workflow)}</span>${age}${cost ? `<span class="meta">${escapeHtml(cost)}</span>` : ""}${sandbox}${pr}</div>
${progressHtml(job, clock)}${reason}${fix}${history}${unsafe}${retrying}${deps}${feedback}${notes}${tail}${unseen}${links}
</div>
${actionsHtml(job, section, csrf)}
</article>`;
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

function visibleNotes(job: JobView): string {
  const lines = job.notes.filter((line) => !looksLikeLog(line));
  if (lines.length === 0) return "";
  return `<div class="note">${lines.map((line) => escapeHtml(line)).join("<br>")}</div>`;
}

export function decisionBody(job: JobView): string {
  const ask = job.ask ? `<div class="ask prose">${renderMarkdown(job.ask)}</div>` : "";
  const policy =
    job.workflow === "review" && job.canApprove
      ? `<p class="meta">Approving posts this draft as a pull request comment. Kiln does not approve the pull request or merge it.</p>`
      : "";
  return `${ask}${policy}${deliverableHtml(job)}`;
}

function activityAttrs(job: JobView): string {
  const activity = job.stallActivityAt ? ` data-activity="${escapeHtml(job.stallActivityAt)}"` : "";
  return ` data-column="${escapeHtml(job.column)}"${activity}`;
}

function progressHtml(job: JobView, clock: BoardClock): string {
  if (job.steps.length === 0) return "";
  const live = activityLiveness({
    column: job.column,
    ...(job.stallActivityAt ? { lastActivityAt: job.stallActivityAt } : {}),
    ...(clock.now !== undefined ? { now: clock.now } : {}),
    stallTimeoutMs: clock.stallTimeoutMs,
  });
  const focus = stepFocus(job);
  const items = job.steps
    .map((step) => {
      const cls = stepClass(step.status);
      const mark = step.status === "done" ? icon("check", "icon mark") : "";
      const current = !job.finished && (step.status === "running" || step.status === "failed") ? ` aria-current="step"` : "";
      return `<li class="step ${cls}"${current}>${mark}<span class="name">${escapeHtml(step.label)}</span></li>`;
    })
    .join("");
  // An outcome is read: the step list carries no outcome words.
  let nowName = "";
  if (focus?.kind === "step") nowName = `<span class="step-now ${stepClass(focus.step.status)}" aria-hidden="true">${escapeHtml(focus.step.label)}</span>`;
  else if (focus) nowName = `<span class="step-now outcome">${escapeHtml(focus.label)}</span>`;
  const liveness = live.liveness === "idle" ? "" : livenessHtml(live);
  const meta = nowName || liveness ? `<div class="progress-meta">${nowName}${liveness}</div>` : "";
  return `<div class="progress"><ol class="steps" aria-label="Steps">${items}</ol>${meta}</div>`;
}

function stepClass(status: StepMark["status"]): string {
  if (status === "done") return "done";
  if (status === "skipped") return "skipped";
  if (status === "running") return "current";
  if (status === "failed") return "failed";
  return "upcoming";
}

function livenessHtml(live: ActivityRead, withDot = true): string {
  const dot = !withDot || live.liveness === "stalled" ? "" : `<span class="live-dot" aria-hidden="true"></span>`;
  return `<span class="liveness ${live.liveness}">${dot}<span class="liveness-label">${escapeHtml(live.label ?? "")}</span></span>`;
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

function timeHtml(iso: string, mode: "rel" | "local" | "clock" | "date"): string {
  const text =
    mode === "rel" ? formatRelative(iso) : mode === "date" ? formatDay(iso) : mode === "clock" ? formatClock(iso) : formatLocal(iso);
  return `<time datetime="${escapeHtml(iso)}" data-time="${mode}">${escapeHtml(text)}</time>`;
}

function clipTail(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  const tail = lines.slice(-8);
  return tail.join("\n");
}

function launchFixHtml(job: JobView): string {
  const fix = job.launchBlock?.fix;
  if (!fix) return "";
  const href = `/settings/repos?${new URLSearchParams({ repo: fix.repo, field: fix.field }).toString()}`;
  return `<p class="links"><a href="${escapeHtml(href)}">Edit ${escapeHtml(fix.repo)} in Settings</a></p>`;
}

function fileLinks(job: BoardJob): string {
  const id = encodeURIComponent(job.jobId);
  const links: string[] = [];
  if (job.spec) links.push(fileLink(`/jobs/${id}/spec`, "file-text", "Spec"));
  if (job.log) links.push(fileLink(`/jobs/${id}/log`, "scroll-text", "Log"));
  if (job.findings) links.push(fileLink(`/jobs/${id}/findings`, "list-checks", "Findings"));
  if (links.length === 0) return "";
  return `<p class="links">${links.join("")}</p>`;
}

function fileLink(href: string, name: IconName, label: string): string {
  return `<a class="text-btn" href="${href}">${icon(name)}<span>${escapeHtml(label)}</span></a>`;
}

function feedbackHtml(job: BoardJob): string {
  if (job.feedback.length === 0) return "";
  const rows = job.feedback
    .map((line) => {
      const href = line.url ? safeUrl(line.url) : undefined;
      const body = href ? `<a href="${escapeHtml(href)}">${escapeHtml(line.label)}</a>` : escapeHtml(line.label);
      return `<li>${body}</li>`;
    })
    .join("");
  return `<ul class="feedback">${rows}</ul>`;
}

function dependsHtml(job: BoardJob): string {
  if (job.dependsOn.length === 0) return "";
  const links = job.dependsOn
    .map((dep) => `<a href="/jobs/${encodeURIComponent(dep.jobId)}">${escapeHtml(dep.jobId)}</a>`)
    .join(", ");
  const detail = job.dependsOn
    .map((dep) => dep.detail)
    .filter((line): line is string => Boolean(line) && line !== job.reason)
    .join("; ");
  return `<p class="deps">depends on ${links}</p>${detail ? `<p class="meta">${escapeHtml(detail)}</p>` : ""}`;
}

function actionsHtml(
  job: BoardJob,
  section: "repos" | "history" | "job",
  csrf: string,
  parts: { gate?: boolean; retry?: boolean; stop?: boolean } = {},
): string {
  const showGate = parts.gate !== false && section === "job";
  const showRetry = parts.retry !== false && (section === "repos" || section === "job");
  const id = encodeURIComponent(job.jobId);
  const forms: string[] = showGate ? gateForms(job, id, csrf) : [];
  if (showRetry && job.retry) forms.push(postForm(`/api/jobs/${id}/retry`, "retry", "Retry", csrf));
  const queueable = (section === "repos" || section === "job") && job.queuePosition !== undefined;
  if (queueable && job.held) forms.push(postForm(`/api/jobs/${id}/release`, "release", "Release", csrf));
  if (queueable && !job.held) {
    forms.push(postForm(`/api/jobs/${id}/next`, "next", "Run next", csrf));
    forms.push(postForm(`/api/jobs/${id}/hold`, "hold", "Hold", csrf));
  }
  if (section === "job" && job.canStop && parts.stop !== false) forms.push(stopForm(job, csrf));
  if (section === "job" && job.canRemove) {
    forms.push(confirmForm(`/api/jobs/${id}/remove`, "remove", "Remove job", "Confirm remove", csrf));
  }
  if (forms.length === 0) return "";
  return `<div class="d-actions">${forms.join("")}</div>`;
}

function stopForm(job: BoardJob, csrf: string): string {
  return confirmForm(`/api/jobs/${encodeURIComponent(job.jobId)}/cancel`, "stop", "Stop job", "Confirm stop", csrf);
}

/** Approve, Reject, and Revise (with a required note), as allowed. `id` is already URL-encoded. */
function gateForms(job: BoardJob, id: string, csrf: string): string[] {
  const forms: string[] = [];
  if (job.canApprove) forms.push(postForm(`/api/jobs/${id}/approve`, "approve", "Approve", csrf));
  if (job.canReject) forms.push(postForm(`/api/jobs/${id}/reject`, "reject", "Reject", csrf));
  if (job.canRevise) {
    forms.push(
      `<form method="post" action="/api/jobs/${id}/revise" class="act revise"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input name="note" type="text" required maxlength="8000" placeholder="Note for the next round" aria-label="Note for the next round" autocomplete="off"><button type="submit">Revise</button></form>`,
    );
  }
  return forms;
}

/** Opening the summary reveals the real submit button, so confirming needs no script. */
function confirmForm(action: string, kind: string, label: string, confirm: string, csrf: string): string {
  return `<details class="act confirm ${kind}"><summary>${label}</summary>${postForm(action, kind, confirm, csrf)}</details>`;
}

function postForm(action: string, kind: string, label: string, csrf: string): string {
  return `<form method="post" action="${action}" class="act ${kind}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button type="submit">${label}</button></form>`;
}

export function elapsed(since: string, clock: BoardClock): string {
  const ms = (clock.now ?? Date.now()) - Date.parse(since);
  return Number.isFinite(ms) && ms >= 0 ? formatDuration(ms) : "";
}

const BACK_LINK = `<a class="btn back" href="/">${icon("arrow-left")}Pipeline</a>`;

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

/** Same strip as showNow in assets/serve.js; change both together. */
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

function statsHtml(stats: StatsDocument): string {
  const windows = (["today", "7d", "30d"] as const)
    .map((window) => {
      const current = stats.window === window ? ` aria-current="page"` : "";
      const label = window === "today" ? "Today" : window;
      return `<a href="/stats?window=${window}"${current}>${label}</a>`;
    })
    .join("");
  const cap = stats.spend.cap === null ? "no cap" : formatDollars(stats.spend.cap);
  const repoRows = tableRows(
    stats.costByRepo.map((row) => [row.repo, formatDollars(row.usd)]),
    "No recorded cost in this window.",
  );
  const workflowRows = tableRows(
    stats.costByWorkflow.map((row) => [row.workflow, formatDollars(row.usd)]),
    "No recorded cost in this window.",
  );
  const classRows = tableRows(
    stats.failuresByClass.map((row) => [row.class, String(row.count)]),
    "No failures in this window.",
  );
  const interventions =
    stats.interventions.total === 0
      ? `<p class="empty">0 interventions</p>`
      : `<ul class="ledger">${stats.interventions.rows
          .map((row) => {
            const reasons = row.reasons.map((reason) => `<li>${escapeHtml(reason.reason)} ${reason.count}</li>`).join("");
            return `<li><span class="mono">${escapeHtml(row.repo)} / ${escapeHtml(row.jobId)}</span> ${row.total}<ul>${reasons}</ul></li>`;
          })
          .join("")}</ul><p class="meta">${stats.interventions.total} ${stats.interventions.total === 1 ? "intervention" : "interventions"}</p>`;
  return `<header class="list-head"><h2>Stats</h2><nav class="range-links" aria-label="Window">${windows}</nav><p class="meta">Since ${timeHtml(stats.since, "local")}</p></header>
<div class="stat-grid">
<section class="stat"><h3>Spend</h3><p class="stat-num">${escapeHtml(formatDollars(stats.spend.usd))}</p><p class="meta">Today ${escapeHtml(stats.spend.day)} / ${escapeHtml(cap)}</p><p class="meta">This window ${escapeHtml(formatDollars(stats.windowUsd))}</p></section>
<section class="stat"><h3>Runs</h3><p class="stat-num">${stats.runs.finished}</p><p class="meta">${stats.runs.started} started · ${stats.runs.finished} finished · ${stats.runs.failed} failed</p>${classRows}</section>
<section class="stat"><h3>Interventions</h3>${interventions}</section>
</div>
<section class="stat"><h3>Cost by repo</h3>${repoRows}</section>
<section class="stat"><h3>Cost by workflow</h3>${workflowRows}</section>`;
}

function reportHtml(report: DayReport): string {
  const cap = report.spend.cap === null ? "no cap" : formatDollars(report.spend.cap);
  const runs =
    report.runs.length === 0
      ? `<p class="empty">Nothing ran today.</p>`
      : `<ul class="runs">${report.runs
          .map((run) => {
            const cost = run.usd === null ? "" : ` · ${escapeHtml(formatDollars(run.usd))}`;
            const klass = run.failureClass ? ` · ${escapeHtml(run.failureClass)}` : "";
            return `<li><a href="/jobs/${encodeURIComponent(run.jobId)}">${escapeHtml(run.title)}</a> <span class="chip ${escapeHtml(run.outcome)}">${escapeHtml(run.outcome)}</span> <span class="meta">${escapeHtml(run.repo)}${klass}${cost}</span> ${timeHtml(run.at, "rel")}</li>`;
          })
          .join("")}</ul>`;
  const interventions =
    report.interventions.total === 0
      ? `<p class="empty">0 interventions</p>`
      : `<ul class="ledger">${report.interventions.rows
          .map((row) => `<li><span class="mono">${escapeHtml(row.repo)} / ${escapeHtml(row.jobId)}</span> ${row.total}</li>`)
          .join("")}</ul>`;
  return `<header class="list-head"><h2>Today</h2><p class="meta">${escapeHtml(report.day)}</p></header>
<div class="stat-grid">
<section class="stat"><h3>Spend</h3><p class="stat-num">${escapeHtml(formatDollars(report.spend.usd))}</p><p class="meta">of ${escapeHtml(cap)}</p></section>
<section class="stat"><h3>Runs</h3><p class="stat-num">${report.runs.length}</p></section>
<section class="stat"><h3>Interventions</h3>${interventions}</section>
</div>
<section class="stat"><h3>What ran</h3>${runs}</section>`;
}

/** Chips wrap up to this many choices. Past it, use a select or combobox. */
const PICK_CHIP_MAX = 5;

function tableRows(rows: string[][], empty: string): string {
  if (rows.length === 0) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<table><tbody>${rows.map((row) => `<tr><td>${escapeHtml(row[0] ?? "")}</td><td class="num">${escapeHtml(row[1] ?? "")}</td></tr>`).join("")}</tbody></table>`;
}

function formatDollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

function intakeSheet(intake: ServePageOptions, attention: AttentionView): string {
  const items = [...attention.needsYou, ...attention.inFlight, ...attention.doneRecently];
  return `<section class="sheet intake" id="intake" aria-label="Add job" hidden>
<div class="d-head">
<div class="num">kiln add</div>
<h3>Add job</h3>
<button type="button" class="close" data-close aria-label="Close">×</button>
</div>
<form id="add-form" class="intake-form">
<div class="intake-body">
<div class="field" id="repo-field"><span class="k" id="repo-label">Repo</span>${repoPicker(intake.repos)}
<p class="field-error" id="repo-error" role="alert" hidden></p></div>
<div class="field" id="workflow-field"><span class="k" id="workflow-label">Workflow</span>${workflowPicker(intake.workflows, new Set(intake.workflowsNeedingTest ?? []))}
<p class="field-error" id="workflow-error" role="alert" hidden></p>
<p class="form-warn" id="intake-warn" role="status" hidden></p></div>
<div class="field"><span class="k" id="source-label">Source</span>
<div class="seg" role="group" aria-labelledby="source-label">
<button type="button" data-source="prompt" aria-pressed="true">Prompt</button>
<button type="button" data-source="spec" aria-pressed="false">Spec file</button>
<button type="button" data-source="tickets" aria-pressed="false">Tickets folder</button>
<button type="button" data-source="jira" aria-pressed="false">Jira</button>
</div></div>
<div data-pane="prompt"><label class="field"><span class="k">Prompt</span><textarea id="prompt-text" rows="4" placeholder="What should this job do?" aria-describedby="prompt-error"></textarea>
<p class="field-error" id="prompt-error" role="alert" hidden></p></label></div>
<div class="field" id="browser-field" hidden>
<div class="k" id="browser-label">Spec file</div>
<div class="fs" id="browser"></div>
<p class="meta" id="picked"></p>
<p class="field-error" id="source-error" role="alert" hidden></p>
</div>
<div data-pane="jira" hidden><label class="field"><span class="k">Jira issue</span><input id="jira-key" type="text" placeholder="PROJ-123 or issue URL" autocomplete="off" spellcheck="false" aria-describedby="jira-error">
<p class="field-error" id="jira-error" role="alert" hidden></p></label></div>
<label class="field" id="issue-field"><span class="k">Issue</span><input id="job-issue" type="text" placeholder="ABC-123" autocomplete="off" spellcheck="false"></label>
<label class="field" id="title-field"><span class="k">Title</span><input id="job-title" type="text" autocomplete="off"></label>
<fieldset class="field" id="after-field"><legend class="k">After</legend><div id="after-list">${afterOptions(items.map((item) => item.job))}</div></fieldset>
<pre class="text preview" id="intake-preview" hidden></pre>
<p class="form-error" id="intake-error" role="alert" hidden></p>
</div>
<div class="form-footer">
<button type="button" class="btn" id="preview-job" hidden>Preview</button>
<button type="button" class="btn" data-close>Cancel</button>
<button type="submit" class="btn primary" id="add-submit" disabled>Add</button>
</div>
</form>
</section>`;
}

function repoListKey(repos: readonly ServeRepoOption[]): string {
  return repos.map((repo) => `${repo.name}\t${repo.path}\t${testFlag(repo)}`).join("\n");
}

/** Matches the flag `serve.js` rebuilds the picker from. Blank when unknown. */
function testFlag(repo: ServeRepoOption): string {
  if (repo.hasTest === undefined) return "";
  return repo.hasTest ? "1" : "0";
}

function hasTestAttr(repo: ServeRepoOption): string {
  if (repo.hasTest === undefined) return "";
  return ` data-has-test="${repo.hasTest ? "true" : "false"}"`;
}

function repoPicker(repos: ServeRepoOption[]): string {
  const list = escapeHtml(repoListKey(repos));
  if (repos.length === 0) {
    return `<div class="picks" id="repo-pick" data-mode="empty" data-value="" data-path="" data-list="${list}" role="group" aria-labelledby="repo-label"><p class="empty">No repos are registered.</p></div>`;
  }
  const selected = repos[0];
  if (!selected) {
    return `<div class="picks" id="repo-pick" data-mode="empty" data-value="" data-path="" data-list="" role="group" aria-labelledby="repo-label"><p class="empty">No repos are registered.</p></div>`;
  }
  if (repos.length > PICK_CHIP_MAX) {
    const options = repos
      .map((repo, index) => {
        const on = repo.name === selected.name;
        return `<li role="option" id="repo-opt-${index}" data-value="${escapeHtml(repo.name)}" data-path="${escapeHtml(repo.path)}"${hasTestAttr(repo)} aria-selected="${on ? "true" : "false"}">${escapeHtml(repo.name)}</li>`;
      })
      .join("");
    return `<div class="combo" id="repo-pick" data-mode="select" data-value="${escapeHtml(selected.name)}" data-path="${escapeHtml(selected.path)}"${hasTestAttr(selected)} data-list="${list}"><input id="repo-pick-query" class="combo-input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="repo-pick-list" aria-labelledby="repo-label" placeholder="Search repos" value="${escapeHtml(selected.name)}" autocomplete="off" spellcheck="false"><ul class="combo-list" id="repo-pick-list" role="listbox" hidden>${options}<li class="empty" role="presentation" hidden>No matching repos.</li></ul></div>`;
  }
  const buttons = repos
    .map((repo, index) => {
      const on = index === 0;
      return `<button type="button" class="pick" data-repo="${escapeHtml(repo.name)}" data-path="${escapeHtml(repo.path)}"${hasTestAttr(repo)} aria-pressed="${on ? "true" : "false"}">${escapeHtml(repo.name)}</button>`;
    })
    .join("");
  return `<div class="picks" id="repo-pick" data-mode="chips" data-value="${escapeHtml(selected.name)}" data-path="${escapeHtml(selected.path)}"${hasTestAttr(selected)} data-list="${list}" role="group" aria-labelledby="repo-label">${buttons}</div>`;
}

function workflowPicker(names: string[], needsTest: ReadonlySet<string>): string {
  const selected = names.includes("feature") ? "feature" : (names[0] ?? "");
  if (names.length === 0 || names.length > PICK_CHIP_MAX) {
    const options =
      names.length === 0
        ? `<option value="">none</option>`
        : names
            .map((name) => `<option value="${escapeHtml(name)}" data-needs-test="${needsTest.has(name) ? "true" : "false"}"${name === selected ? " selected" : ""}>${escapeHtml(name)}</option>`)
            .join("");
    return `<select id="workflow" name="workflow" aria-labelledby="workflow-label">${options}</select>`;
  }
  const buttons = names
    .map(
      (name) =>
        `<button type="button" data-workflow="${escapeHtml(name)}" aria-pressed="${name === selected ? "true" : "false"}" data-needs-test="${needsTest.has(name) ? "true" : "false"}">${escapeHtml(name)}</button>`,
    )
    .join("");
  return `<div class="seg" id="workflow-pick" data-mode="chips" data-workflow="${escapeHtml(selected)}" role="group" aria-labelledby="workflow-label">${buttons}</div>`;
}

function afterLabel(job: StatusJobView): string {
  const title = job.title.trim();
  if (!title || title === job.jobId) return job.jobId;
  return `${job.jobId} — ${title}`;
}

function afterOptions(jobs: StatusJobView[]): string {
  const open = jobs.filter((job) => job.state !== "done");
  if (open.length === 0) return `<p class="empty">No open jobs.</p>`;
  return open
    .map(
      (job) =>
        `<label class="after"><input type="checkbox" name="after" value="${escapeHtml(job.jobId)}"><span>${escapeHtml(afterLabel(job))}</span></label>`,
    )
    .join("");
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

function document(options: {
  css: string;
  title: string;
  needsYou: number;
  revision: string;
  csrf?: string;
  section: string;
  theme?: BoardThemeId;
  stallTimeoutMs?: number;
  live: boolean;
  body: string;
}): string {
  const theme = options.theme ?? DEFAULT_BOARD_THEME;
  const stall = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.title)}</title>
${faviconLink(options.css, theme)}
${options.live ? `<script>try{if(localStorage.getItem("kiln-nav")==="collapsed")document.documentElement.setAttribute("data-nav","collapsed")}catch(e){}</script>` : ""}
<style>
${options.css}
</style>
</head>
<body data-section="${escapeHtml(options.section)}" data-needs-you="${options.needsYou}" data-revision="${escapeHtml(options.revision)}" data-csrf="${escapeHtml(options.csrf ?? "")}" data-pick-limit="${PICK_CHIP_MAX}" data-stall="${stall}" data-quiet="${QUIET_AFTER_MS}">
${options.body}
${options.live ? `<script>\n${LIVE_SCRIPT}\n</script>` : ""}
</body>
</html>
`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
