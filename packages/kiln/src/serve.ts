import { parseActivityCursor, readRunActivity, type ActivityFeed } from "./activity.js";
import { buildInboxView, type InboxView } from "./inbox-payload.js";
import type { InboxExtras } from "./inbox-view.js";
import { buildJobPageView } from "./job-page-view.js";
import { buildStepPageView } from "./step-page-view.js";
import { readRunArtifacts } from "./artifacts.js";
import { groupsFromPlan } from "./phase-groups.js";
import { fork } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, realpathSync, statSync, writeFile } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { AUTH_PREFLIGHT_PREFIX } from "./auth.js";
import { loadKilnConfig, reviewBotsFor, type LoadedKilnConfig } from "./config.js";
import {
  answerJob,
  cancelJob,
  cancelQueuedJobs,
  holdJob,
  prioritizeJob,
  readStatus,
  releaseJob,
  removeJob,
  retryJob,
  reviseJob,
  answerThread,
  THREAD_ACTIONS,
  ThreadActionError,
  startupRecovery,
} from "./driver.js";
import { browse } from "./fs-browse.js";
import {
  branchOf,
  buildBoard,
  dayReport,
  jobDetail,
  parseSeenQuery,
  parseStatsWindow,
  localBranchExists,
  readBranchCommits,
  readDiffFiles,
  readDiffPatch,
  readDiffStat,
  readOriginHead,
  type ReviewRange,
  statsFor,
  unseenChanges,
  type BoardDocument,
  type DiffFile,
  type JobDetail,
  type StatWindow,
} from "./board-view.js";
import { appendEvent, eventsForJob, eventsPath, readEvents } from "./events.js";
import { INVESTIGATION_WORKFLOW } from "./findings.js";
import { renderMarkdown } from "./markdown.js";
import { cachedGitHub, defaultHost, type KilnHost, type PullRequestViewCache, type PullRequestViewEntry } from "./host.js";
import { intakeJobs } from "./intake-http.js";
import { isJobId, jobBasename, packageRoot } from "./paths.js";
import { pullRequestPanel, snapshotKey, type PullRequestSnapshotCache } from "./pr-panel.js";
import { SANDBOX_PREFLIGHT_PREFIX, sandboxTargets } from "./sandbox.js";
import type { KilnStatus } from "./attention.js";
import type { StatusJobView } from "./report.js";
import { ttlCached } from "./ttl-cache.js";
import { shellFaviconHref } from "./favicon.js";
import { renderMessagePage } from "./message-page.js";
import { allJobs, isSettingsSection } from "./view-helpers.js";
import { doneMetrics, startedPhaseIds } from "./job-view.js";
import { STEP_NAME, planOf, readStepResult } from "./step-result.js";
import { formatSpend, isPaused, pauseFactory, resumeFactory, spendFor } from "./rails.js";
import { kilnVersion } from "./project.js";
import { readSettings, saveSettings, settingsStatus } from "./settings.js";
import type { TickReply, TickRequest } from "./tick-worker.js";
import { resolveBoardTheme } from "./theme.js";
import { triggerRows } from "./triggers.js";
import { formatServeStartup } from "./version.js";
import { UI_ROUTES, readUiAsset, renderUiShell } from "./ui-shell.js";
import { buildPipelineView, type PipelineView } from "./pipeline-view.js";
import {
  REUSED_BUILTIN_NAME,
  WORKFLOW_NAME,
  listWorkflowNames,
  workflowNamesNeedingTest,
  overlayLoadCounts,
  workflowEntries,
} from "./workflow.js";
import { listWorkflowViews, workflowView } from "./workflow-view.js";
import {
  WorkflowFileError,
  checkWorkflow,
  editWorkflowStep,
  cloneWorkflow,
  copiedFromOf,
  deleteWorkflow,
  readWorkflowSource,
  saveWorkflow,
  workflowDiff,
} from "./workflow-files.js";

export interface ServeOptions {
  config: LoadedKilnConfig;
  /** TCP port. `0` asks the OS for an ephemeral port. */
  port: number;
  /** Seconds between ticks. Omit to leave the factory where it is. */
  tickSeconds?: number;
}

const BODY_LIMIT = 65_536;
const TEXT_LIMIT = 100_000;

interface LiveConfig {
  config: LoadedKilnConfig;
  secrets: string[];
  /** Seconds between ticks while serving, undefined when ticks are off. The shell footer shows it. */
  tickSeconds?: number;
  /** Set while the file on disk fails to load. The last good config stays in `config`. */
  configError?: string;
  mtimeMs: number;
  size: number;
}

interface ServeRepo {
  name: string;
  path: string;
  hasTest: boolean;
}

/**
 * Local UI over the same derived job view as `kiln status`.
 * Listens on 127.0.0.1 only. Resolves when the process is signalled.
 */
export function startServe(options: ServeOptions): Promise<void> {
  // With ticks on, the first tick (a child process) does startup recovery after serve is listening: its `gh` calls
  // take ~0.6s per open PR, and running them here held the port closed for 20s+. Without ticks nothing else would.
  if (options.tickSeconds === undefined) startupRecovery(options.config);
  const csrf = randomBytes(32).toString("hex");
  const state = openLiveConfig(options.config);
  if (options.tickSeconds !== undefined) state.tickSeconds = options.tickSeconds;
  let port = options.port;

  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      void handle(req, res, state, () => port, csrf).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const status = statusCode(error) ?? 500;
        sendJson(res, status, { error: redact(message, state.secrets) }, state.secrets);
      });
    });

    server.on("error", reject);

    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    let firstTick: NodeJS.Timeout | undefined;
    let triggerStartup = true;
    let ticking = false;

    const shutdown = (): void => {
      if (stopped) return;
      stopped = true;
      tickChild?.kill("SIGTERM");
      if (timer) clearInterval(timer);
      if (firstTick) clearTimeout(firstTick);
      server.close(() => resolvePromise());
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);

    server.listen(options.port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("kiln serve did not bind a TCP port."));
        return;
      }
      port = address.port;
      process.stdout.write(
        redact(
          formatServeStartup({
            node: process.version,
            home: state.config.kilnDir,
            url: `http://${address.address}:${address.port}`,
            ...(options.tickSeconds !== undefined ? { tickSeconds: options.tickSeconds } : {}),
            paused: isPaused(state.config.kilnDir),
            sandbox: sandboxTargets(state.config)[0]?.mode ?? "off",
            overlay: overlayLoadCounts(state.config.overlay, state.config.reviewPrompt),
          }),
          state.secrets,
        ),
      );
      if (options.tickSeconds === undefined) return;
      const tick = (): void => {
        if (stopped) return;
        const startup = triggerStartup;
        triggerStartup = false;
        refreshLiveConfig(state);
        // A tick still running is not joined by a second one. The next interval tries again.
        if (ticking) {
          triggerStartup = startup;
          return;
        }
        ticking = true;
        startTick(state, startup, () => {
          ticking = false;
        });
      };
      ticksRun = true;
      loadPullRequestViews(state.config.kilnDir);
      firstTick = setTimeout(tick, 0);
      timer = setInterval(tick, options.tickSeconds * 1000);
    });
  });
}

/**
 * Pull request state for this serve process. Deriving a job's state runs
 * `gh pr view`, about a second each, and a page derives it several times.
 * The tick refreshes this cache. Page requests read it.
 */
const pullRequestViews: PullRequestViewCache = new Map();

/** What the last ticks read of each open pull request. The job page shows it and never asks gh itself. */
const pullRequestSnapshots: PullRequestSnapshotCache = new Map();

/**
 * True when ticks run. Then pages read pull request state from `pullRequestViews` only, however old: a page that
 * missed the cache would run `gh pr view` for every job on the main thread, ~0.6s each, and nothing else (not even
 * the desktop's readiness poll, or a button click) is answered meanwhile. A page shows the pull request as not
 * loaded until a tick has read it. The cache is saved to `PR_VIEW_FILE`, so a restart starts warm, not blank.
 */
let ticksRun = false;

const PR_VIEW_FILE = "pr-views.json";

function loadPullRequestViews(kilnDir: string): void {
  try {
    const saved = JSON.parse(readFileSync(join(kilnDir, PR_VIEW_FILE), "utf8")) as [string, PullRequestViewEntry][];
    for (const [key, entry] of saved) if (entry.view) pullRequestViews.set(key, entry);
  } catch {
    // Missing or unreadable: start cold, the first tick fills it.
  }
}

function savePullRequestViews(kilnDir: string): void {
  const saved = [...pullRequestViews].filter(([, entry]) => entry.view);
  writeFile(join(kilnDir, PR_VIEW_FILE), JSON.stringify(saved), () => {});
}

/** The tick child now running. Serve stopping must not leave it holding `tick.lock` for the next serve and for stop/revise clicks. */
let tickChild: ReturnType<typeof fork> | undefined;

function pageHost(): KilnHost {
  const host = defaultHost();
  return { ...host, github: cachedGitHub(host.github, { cache: pullRequestViews, mode: "read", stale: ticksRun }) };
}

/**
 * Run one tick in a child process, so its synchronous `gh` and `git` calls
 * do not hold page requests. The child's pull request reads land in the
 * cache that pages read from.
 */
function startTick(state: LiveConfig, triggerStartup: boolean, done: () => void): void {
  const secrets = state.secrets;
  const fail = (message: string): void => {
    process.stderr.write(`tick: ${redact(message, secrets)}\n`);
  };
  let child: ReturnType<typeof fork>;
  try {
    child = fork(fileURLToPath(new URL("./tick-worker.js", import.meta.url)), [], { serialization: "advanced" });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    done();
    return;
  }
  child.once("message", (reply: TickReply) => {
    for (const [key, entry] of reply.views) pullRequestViews.set(key, entry);
    savePullRequestViews(state.config.kilnDir);
    for (const [key, entry] of reply.snapshots) pullRequestSnapshots.set(key, entry);
    if (reply.error !== undefined) fail(reply.error);
    const report = reply.report ?? "";
    if (report.startsWith(SANDBOX_PREFLIGHT_PREFIX) || report.startsWith(AUTH_PREFLIGHT_PREFIX)) {
      const tickAt = report.indexOf("\ntick ");
      const head = tickAt === -1 ? report : report.slice(0, tickAt);
      process.stderr.write(`${redact(head.trimEnd(), secrets)}\n`);
    }
  });
  child.once("error", (error) => fail(error.message));
  tickChild = child;
  child.once("exit", () => {
    if (tickChild === child) tickChild = undefined;
    done();
  });
  const request: TickRequest = { config: state.config, triggerStartup };
  child.send(request);
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  state: LiveConfig,
  boundPort: () => number,
  csrf: string,
): Promise<void> {
  refreshLiveConfig(state);
  const config = state.config;
  const secrets = state.secrets;
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;

  const font = method === "GET" ? /^\/assets\/fonts\/((?:source-sans-3|jetbrains-mono)-latin\.woff2)$/.exec(path)?.[1] : undefined;
  if (font) {
    const file = join(packageRoot(), "assets", "fonts", font);
    if (!existsSync(file)) {
      res.writeHead(404, { Connection: "close" });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "font/woff2",
      Connection: "close",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(readFileSync(file));
    return;
  }

  const uiAsset = method === "GET" ? /^\/assets\/app\/([a-z.]+)$/.exec(path)?.[1] : undefined;
  if (uiAsset) {
    const asset = readUiAsset(uiAsset);
    if (!asset) {
      res.writeHead(404, { Connection: "close" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": asset.type, Connection: "close", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    res.end(asset.body);
    return;
  }

  // Pages the React app serves.
  if (method === "GET" && UI_ROUTES.has(path)) {
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  // The React Settings page: /settings and one path per section.
  if (method === "GET" && (path === "/settings" || isSettingsSection(/^\/settings\/([^/]+)$/.exec(path)?.[1] ?? ""))) {
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  // The tab icon in a theme's accent, for a page that changes theme without a reload.
  if (method === "GET" && path === "/api/favicon") {
    sendJson(res, 200, { href: shellFaviconHref(resolveBoardTheme(url.searchParams.get("theme"))) }, secrets);
    return;
  }

  if (method === "GET" && path === "/favicon.ico") {
    res.writeHead(204, { Connection: "close", "Cache-Control": "no-store" });
    res.end();
    return;
  }

  if (method === "GET" && path === "/api/settings") {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    const result = readSettings(config.configPath);
    if (!result.ok) {
      sendJson(res, result.status, result.body, secrets);
      return;
    }
    sendJson(res, 200, { ...result.document, ...settingsStatus(config) }, secrets);
    return;
  }

  if (method === "GET" && path === "/workflows.json") {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    const views = await listWorkflowViews(config);
    const workflows = views.map((entry) => {
      if (entry.source !== "user" || entry.error === REUSED_BUILTIN_NAME) return entry;
      try {
        const copiedFrom = copiedFromOf(readFileSync(join(config.overlay.workflowsDir, `${entry.name}.yaml`), "utf8"));
        return copiedFrom ? { ...entry, copiedFrom } : entry;
      } catch {
        return entry;
      }
    });
    sendJson(res, 200, { workflows }, secrets);
    return;
  }

  const diffOf = method === "GET" ? /^\/api\/workflows\/([^/]+)\/diff$/.exec(path)?.[1] : undefined;
  if (diffOf !== undefined) {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    try {
      sendJson(res, 200, await workflowDiff(config, decodeURIComponent(diffOf)), secrets);
    } catch (error) {
      sendWorkflowError(res, error, secrets);
    }
    return;
  }

  const sourceOf = method === "GET" ? /^\/api\/workflows\/([^/]+)\/source$/.exec(path)?.[1] : undefined;
  if (sourceOf !== undefined) {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    try {
      sendJson(res, 200, readWorkflowSource(config, decodeURIComponent(sourceOf)), secrets);
    } catch (error) {
      sendWorkflowError(res, error, secrets);
    }
    return;
  }

  const workflowJson = method === "GET" ? /^\/workflows\/([^/]+)\.json$/.exec(path)?.[1] : undefined;
  if (workflowJson !== undefined) {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    let name: string;
    try {
      name = decodeURIComponent(workflowJson);
    } catch {
      name = "";
    }
    if (!WORKFLOW_NAME.test(name)) {
      sendJson(res, 400, { error: "Workflow name must use only letters, digits, dots, underscores, and hyphens." }, secrets);
      return;
    }
    if (!workflowEntries(config.overlay.workflowsDir).some((entry) => entry.name === name)) {
      sendJson(res, 404, { error: `Unknown workflow ${name}.` }, secrets);
      return;
    }
    sendJson(res, 200, await workflowView(config, name), secrets);
    return;
  }

  if (method === "GET" && path === "/api/fs") {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    try {
      sendJson(res, 200, browse(homedir(), url.searchParams.get("path") ?? undefined), secrets);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, statusCode(error) ?? 500, { error: message }, secrets);
    }
    return;
  }

  const saveOf = method === "PUT" ? /^\/api\/workflows\/([^/]+)$/.exec(path)?.[1] : undefined;
  if (saveOf !== undefined) {
    const raw = await readBody(req);
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    if (!csrfOk(csrf, req, raw)) {
      sendJson(res, 403, { error: "CSRF token rejected." }, secrets);
      return;
    }
    const body = jsonObject(raw);
    try {
      if (!body) throw new WorkflowFileError("Request body must be a JSON object.", 400);
      sendJson(res, 200, await saveWorkflow(config, decodeURIComponent(saveOf), body.text, body.base), secrets);
    } catch (error) {
      sendWorkflowError(res, error, secrets);
    }
    return;
  }

  if (method === "PUT" && path === "/api/settings") {
    const raw = await readBody(req);
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    if (!csrfOk(csrf, req, raw)) {
      sendJson(res, 403, { error: "CSRF token rejected." }, secrets);
      return;
    }
    await putSettings(req, res, state, raw);
    return;
  }

  if (method === "POST") {
    // Whatever this click changes, the page that refetches next must see it, not a snapshot from before.
    statusSnapshots.clear();
    res.once("finish", () => statusSnapshots.clear());
    const raw = await readBody(req);
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    if (!csrfOk(csrf, req, raw)) {
      sendJson(res, 403, { error: "CSRF token rejected." }, secrets);
      return;
    }
    if (path === "/api/jobs") {
      await createJob(req, res, state, raw);
      return;
    }
    const checkOf = /^\/api\/workflows\/([^/]+)\/check$/.exec(path)?.[1];
    if (checkOf !== undefined) {
      const body = jsonObject(raw);
      try {
        if (!body) throw new WorkflowFileError("Request body must be a JSON object.", 400);
        sendJson(res, 200, await checkWorkflow(config, decodeURIComponent(checkOf), body.text), secrets);
      } catch (error) {
        sendWorkflowError(res, error, secrets);
      }
      return;
    }
    const stepOf = /^\/api\/workflows\/([^/]+)\/step$/.exec(path)?.[1];
    if (stepOf !== undefined) {
      const body = jsonObject(raw);
      try {
        if (!body) throw new WorkflowFileError("Request body must be a JSON object.", 400);
        sendJson(res, 200, editWorkflowStep(config, decodeURIComponent(stepOf), body.text, body), secrets);
      } catch (error) {
        sendWorkflowError(res, error, secrets);
      }
      return;
    }
    if (path === "/api/workflows/clone" || path === "/api/workflows/delete") {
      const body = jsonObject(raw);
      try {
        if (!body) throw new WorkflowFileError("Request body must be a JSON object.", 400);
        if (path === "/api/workflows/clone") sendJson(res, 200, cloneWorkflow(config, body.from, body.name), secrets);
        else {
          deleteWorkflow(config, body.name);
          sendJson(res, 200, { ok: true }, secrets);
        }
      } catch (error) {
        sendWorkflowError(res, error, secrets);
      }
      return;
    }
    if (path === "/api/jobs/cancel") {
      await cancelQueued(res, config, secrets, raw);
      return;
    }
    if (path === "/api/pause" || path === "/api/resume") {
      const pausing = path === "/api/pause";
      const changed = pausing ? pauseFactory(config.kilnDir) : resumeFactory(config.kilnDir);
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true, paused: pausing, changed }, secrets);
        return;
      }
      redirect(res, redirectTarget(req));
      return;
    }
    const action = /^\/api\/jobs\/([^/]+)\/(approve|reject|retry|revise|cancel|remove|next|hold|release|thread)$/.exec(path);
    if (!action?.[1] || !action[2]) {
      sendJson(res, 404, { error: "Not found." }, secrets);
      return;
    }
    const jobId = parseJobId(action[1]);
    if (!jobId) {
      sendJson(res, 404, { error: "Not found." }, secrets);
      return;
    }
    if (action[2] === "retry") {
      await retry(req, res, config, secrets, jobId);
      return;
    }
    if (action[2] === "cancel" || action[2] === "remove") {
      stopOrRemove(req, res, config, secrets, jobId, action[2]);
      return;
    }
    if (action[2] === "next" || action[2] === "hold" || action[2] === "release") {
      queueAction(req, res, config, secrets, jobId, action[2]);
      return;
    }
    if (action[2] === "revise") {
      await revise(req, res, config, secrets, jobId, raw);
      return;
    }
    if (action[2] === "thread") {
      threadAnswer(res, config, secrets, jobId, raw);
      return;
    }
    if (action[2] !== "approve" && action[2] !== "reject") {
      sendJson(res, 404, { error: "Not found." }, secrets);
      return;
    }
    await answer(req, res, config, secrets, jobId, action[2]);
    return;
  }

  if (method !== "GET" && method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed." }, secrets);
    return;
  }

  if (path === "/api/jobs" || path === "/api/status") {
    sendJson(res, 200, statusDocument(state), secrets);
    return;
  }
  if (path === "/api/pipeline") {
    sendJson(res, 200, pipelinePayload(state), secrets);
    return;
  }
  if (path === "/api/inbox") {
    sendJson(res, 200, inboxPayload(state), secrets);
    return;
  }
  if (path === "/api/board") {
    sendJson(res, 200, boardPayload(state), secrets);
    return;
  }
  if (path === "/api/stats") {
    const window = parseStatsWindow(url.searchParams.get("window"));
    if (!window) {
      sendJson(res, 400, { error: "window must be today, 7d, or 30d." }, secrets);
      return;
    }
    sendJson(res, 200, statsDocument(state, window), secrets);
    return;
  }
  if (path === "/api/report") {
    sendJson(res, 200, reportDocument(state), secrets);
    return;
  }
  if (path === "/api/intake") {
    sendJson(res, 200, intakeDocument(state), secrets);
    return;
  }
  if (path === "/api/triggers") {
    sendJson(res, 200, triggerRows(state.config, readEvents(state.config.kilnDir, { warn: () => {} })), secrets);
    return;
  }
  if (path === "/api/unseen") {
    sendJson(res, 200, unseenDocument(state, url.searchParams.getAll("seen")), secrets);
    return;
  }
  if (path === "/api/events") {
    const jobId = url.searchParams.get("job_id");
    if (!jobId || !isJobId(jobId)) {
      sendJson(res, 400, { error: "job_id is required." }, secrets);
      return;
    }
    sendJson(res, 200, { job_id: jobId, events: eventsForJob(config.kilnDir, jobId) }, secrets);
    return;
  }

  const apiDiff = /^\/api\/jobs\/([^/]+)\/diff$/.exec(path);
  if (apiDiff?.[1]) {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    const jobId = parseJobId(apiDiff[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    const file = url.searchParams.get("path");
    if (!job || !file) {
      sendJson(res, job ? 400 : 404, { error: job ? "path is required." : "Not found." }, secrets);
      return;
    }
    const repo = state.config.repos[job.repo];
    const range = changeRange(state, job, readEvents(state.config.kilnDir, { warn: () => {} }));
    // Only files the numstat lists: the path never reaches git unvetted.
    const listed = repo && range ? readDiffFiles(repo.path, range.base, range.branch) : undefined;
    if (!repo || !range || !listed?.some((entry) => entry.path === file)) {
      sendJson(res, 404, { error: "No such file in this diff." }, secrets);
      return;
    }
    const read = readDiffPatch(repo.path, range.base, range.branch, file);
    if (!read) {
      sendJson(res, 404, { error: "The diff could not be read." }, secrets);
      return;
    }
    sendJson(res, 200, { path: file, ...read }, secrets);
    return;
  }

  const apiActivity = /^\/api\/jobs\/([^/]+)\/activity$/.exec(path);
  if (apiActivity?.[1]) {
    if (!originAllowed(req, boundPort())) {
      sendJson(res, 403, { error: "Cross-origin request rejected." }, secrets);
      return;
    }
    const jobId = parseJobId(apiActivity[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    if (!job) {
      sendJson(res, 404, { error: jobId ? `No job ${jobId}.` : "Not found." }, secrets);
      return;
    }
    const after = url.searchParams.get("after");
    if (parseActivityCursor(after) === undefined) {
      sendJson(res, 400, { error: "after must be a phase cursor." }, secrets);
      return;
    }
    const feed = readRunActivity(runDirOf(config, job), {
      running: job.state === "running" || job.state === "approved",
      after: after ?? "",
      ...(job.logTail ? { logText: job.logTail } : {}),
    });
    sendJson(res, 200, { jobId: job.jobId, ...feed }, secrets);
    return;
  }

  const apiDetail = /^\/api\/jobs\/([^/]+)\/detail$/.exec(path);
  if (apiDetail?.[1]) {
    const jobId = parseJobId(apiDetail[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    if (!job) {
      sendJson(res, 404, { error: jobId ? `No job ${jobId}.` : "Not found." }, secrets);
      return;
    }
    sendJson(res, 200, detailDocument(state, job), secrets);
    return;
  }

  const apiStep = /^\/api\/jobs\/([^/]+)\/steps\/([^/]+)$/.exec(path);
  if (apiStep?.[1] && apiStep[2]) {
    const found = resolveStep(state, apiStep[1], apiStep[2], null);
    if (found.error) {
      sendJson(res, found.error.status, { error: found.error.message }, secrets);
      return;
    }
    const { detail, activity, runDir, stepId } = found;
    sendJson(res, 200, buildStepPageView(detail, activity, stepId, readStepResult(runDir, stepId), { stallTimeoutMs: config.stallTimeoutMs }), secrets);
    return;
  }

  const apiText = /^\/api\/jobs\/([^/]+)\/text\/(spec|log|findings)$/.exec(path);
  if (apiText?.[1] && (apiText[2] === "spec" || apiText[2] === "log" || apiText[2] === "findings")) {
    const jobId = parseJobId(apiText[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    const text: ReturnType<typeof textOf> = job ? textOf(config, job, apiText[2]) : { error: jobId ? `No job ${jobId}.` : "Not found." };
    if (text.error !== undefined) {
      sendJson(res, 404, { error: text.error }, secrets);
      return;
    }
    // Findings are agent output, so mask secrets before rendering: markdown escaping or emphasis could change a secret's bytes and slip past the mask sendJson applies after.
    const shown = apiText[2] === "findings" ? redact(text.text, secrets) : text.text;
    sendJson(res, 200, { jobId: job?.jobId, title: text.title, text: shown, ...(apiText[2] === "findings" ? { html: renderMarkdown(shown) } : {}) }, secrets);
    return;
  }

  const apiPage = /^\/api\/jobs\/([^/]+)\/page$/.exec(path);
  if (apiPage?.[1]) {
    const jobId = parseJobId(apiPage[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    if (!job) {
      sendJson(res, 404, { error: jobId ? `No job ${jobId}.` : "Not found." }, secrets);
      return;
    }
    const detail = detailDocument(state, job);
    const runDir = runDirOf(config, job);
    const activity = readRunActivity(runDir, {
      running: detail.job.state === "running" || detail.job.state === "approved",
      ...(job.logTail ? { logText: job.logTail } : {}),
    });
    const plan = runDir ? groupsFromPlan(planOf(runDir)) : [];
    sendJson(res, 200, buildJobPageView(detail, activity, plan, { stallTimeoutMs: config.stallTimeoutMs }, readRunArtifacts(runDir)), secrets);
    return;
  }

  const apiJob = /^\/api\/jobs\/([^/]+)$/.exec(path);
  if (apiJob?.[1]) {
    const jobId = parseJobId(apiJob[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    if (!job) {
      sendJson(res, 404, { error: jobId ? `No job ${jobId}.` : "Not found." }, secrets);
      return;
    }
    sendJson(res, 200, job, secrets);
    return;
  }

  // The board has Needs you and Needs a hand as columns. Old links land there.
  if (path === "/hand") {
    redirect(res, "/inbox?kind=stuck");
    return;
  }

  const repoPage = /^\/repos\/([^/]+)$/.exec(path);
  if (repoPage?.[1]) {
    let name: string;
    try {
      name = decodeURIComponent(repoPage[1]);
    } catch {
      sendHtml(res, 404, renderMessagePage("Not found", "Not found.", config.boardTheme), secrets);
      return;
    }
    if (!state.config.repos[name]) {
      sendHtml(res, 404, renderMessagePage("Not found", `No repo ${name}.`, config.boardTheme), secrets);
      return;
    }
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  const workflowPage = method === "GET" ? /^\/workflows\/([^/]+?)(?:\/edit)?$/.exec(path)?.[1] : undefined;
  if (workflowPage !== undefined && !workflowPage.endsWith(".json")) {
    let name = "";
    try {
      name = decodeURIComponent(workflowPage);
    } catch {
      /* a malformed name is unknown below */
    }
    if (!workflowEntries(config.overlay.workflowsDir).some((entry) => entry.name === name)) {
      sendHtml(res, 404, renderMessagePage("Not found", `No workflow ${name || "with that name"}.`, config.boardTheme), secrets);
      return;
    }
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  const jobPage = /^\/jobs\/([^/]+)$/.exec(path);
  if (jobPage?.[1]) {
    const jobId = parseJobId(jobPage[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    if (!job) {
      sendHtml(res, 404, renderMessagePage("Not found", jobId ? `No job ${jobId}.` : "Not found.", config.boardTheme), secrets);
      return;
    }
    const tabRaw = url.searchParams.get("tab");
    if (tabRaw && tabRaw !== "overview" && tabRaw !== "live" && tabRaw !== "changes" && tabRaw !== "log" && tabRaw !== "timeline") {
      sendHtml(res, 400, renderMessagePage("Job", "tab must be overview, live, changes, log, or timeline.", config.boardTheme), secrets);
      return;
    }
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  const stepPage = /^\/jobs\/([^/]+)\/steps\/([^/]+)$/.exec(path);
  if (stepPage?.[1] && stepPage[2]) {
    const found = resolveStep(state, stepPage[1], stepPage[2], url.searchParams.get("view"));
    if (found.error) {
      sendHtml(res, found.error.status, renderMessagePage(found.error.status === 400 ? "Step" : "Not found", found.error.message, config.boardTheme), secrets);
      return;
    }
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  const page = /^\/jobs\/([^/]+)\/(spec|log|findings)$/.exec(path);
  if (page?.[1] && (page[2] === "spec" || page[2] === "log" || page[2] === "findings")) {
    const jobId = parseJobId(page[1]);
    const job = jobId ? findJob(config, jobId) : undefined;
    if (!job) {
      sendHtml(res, 404, renderMessagePage("Not found", jobId ? `No job ${jobId}.` : "Not found.", config.boardTheme), secrets);
      return;
    }
    const text = textOf(config, job, page[2]);
    if (text.error !== undefined) {
      sendHtml(res, 404, renderMessagePage("Not found", text.error, config.boardTheme), secrets);
      return;
    }
    sendUiShell(res, renderUiShell(config.boardTheme, csrf), secrets);
    return;
  }

  if (path.startsWith("/api/")) sendJson(res, 404, { error: "Not found." }, secrets);
  else sendHtml(res, 404, renderMessagePage("Not found", "Not found.", config.boardTheme), secrets);
}

async function cancelQueued(
  res: ServerResponse,
  config: LoadedKilnConfig,
  secrets: string[],
  raw: string,
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    sendJson(res, 400, { error: "Request body is not JSON." }, secrets);
    return;
  }
  if (!isRecord(parsed) || parsed.queued !== true) {
    sendJson(res, 400, { error: "Cancel requires queued: true." }, secrets);
    return;
  }
  const repo = parsed.repo;
  const workflow = parsed.workflow;
  if (repo !== undefined && typeof repo !== "string") {
    sendJson(res, 400, { error: "repo must be a string." }, secrets);
    return;
  }
  if (workflow !== undefined && typeof workflow !== "string") {
    sendJson(res, 400, { error: "workflow must be a string." }, secrets);
    return;
  }
  try {
    const result = cancelQueuedJobs(config, {
      ...(typeof repo === "string" && repo.length > 0 ? { repo } : {}),
      ...(typeof workflow === "string" && workflow.length > 0 ? { workflow } : {}),
    });
    sendJson(res, 200, { ok: true, cancelled: result.cancelled }, secrets);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(res, 400, { error: message }, secrets);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function answer(
  req: IncomingMessage,
  res: ServerResponse,
  config: LoadedKilnConfig,
  secrets: string[],
  jobId: string,
  choice: "approve" | "reject",
): Promise<void> {
  try {
    answerJob(config, jobId, choice, pageHost());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("No job ") ? 404 : 409;
    if (wantsJson(req)) sendJson(res, status, { error: message }, secrets);
    else sendHtml(res, status, renderMessagePage("Could not answer", message, config.boardTheme), secrets);
    return;
  }
  const job = findJob(config, jobId, true);
  if (wantsJson(req)) {
    sendJson(res, 200, { ok: true, job }, secrets);
    return;
  }
  redirect(res, redirectTarget(req));
}

async function revise(
  req: IncomingMessage,
  res: ServerResponse,
  config: LoadedKilnConfig,
  secrets: string[],
  jobId: string,
  raw: string,
): Promise<void> {
  const note = noteFromBody(req, raw);
  if (!note) {
    const message = "A revise note is required.";
    if (wantsJson(req)) sendJson(res, 400, { error: message }, secrets);
    else sendHtml(res, 400, renderMessagePage("Could not revise", message, config.boardTheme), secrets);
    return;
  }
  try {
    reviseJob(config, jobId, note, pageHost());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("No job ") ? 404 : 409;
    if (wantsJson(req)) sendJson(res, status, { error: message }, secrets);
    else sendHtml(res, status, renderMessagePage("Could not revise", message, config.boardTheme), secrets);
    return;
  }
  const job = findJob(config, jobId, true);
  if (wantsJson(req)) {
    sendJson(res, 200, { ok: true, job }, secrets);
    return;
  }
  redirect(res, redirectTarget(req));
}

/** The Inbox's Fix, Won't fix and Later buttons for a review thread Kiln left for the operator. */
function threadAnswer(res: ServerResponse, config: LoadedKilnConfig, secrets: string[], jobId: string, raw: string): void {
  let body: { threadId?: unknown; action?: unknown; note?: unknown };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    sendJson(res, 400, { error: "Send JSON." }, secrets);
    return;
  }
  const action = THREAD_ACTIONS.find((candidate) => candidate === body.action);
  if (!action || typeof body.threadId !== "string" || body.threadId.length === 0 || body.threadId.length > 200) {
    sendJson(res, 400, { error: "Name a thread and one of fix, decline or later." }, secrets);
    return;
  }
  const note = typeof body.note === "string" ? body.note : "";
  if (note.length > 2_000) {
    sendJson(res, 400, { error: "A note must be 2000 characters or fewer." }, secrets);
    return;
  }
  try {
    answerThread(config, jobId, { threadId: body.threadId, action, note }, pageHost());
  } catch (error) {
    if (error instanceof ThreadActionError) {
      sendJson(res, error.status, { error: error.message }, secrets);
      return;
    }
    throw error;
  }
  sendJson(res, 200, { ok: true }, secrets);
}

function noteFromBody(req: IncomingMessage, raw: string): string | undefined {
  const type = headerValue(req.headers["content-type"]);
  if (type.includes("application/json")) {
    try {
      const parsed = JSON.parse(raw) as { note?: unknown };
      return typeof parsed.note === "string" ? parsed.note : undefined;
    } catch {
      return undefined;
    }
  }
  return new URLSearchParams(raw).get("note") ?? undefined;
}

async function retry(
  req: IncomingMessage,
  res: ServerResponse,
  config: LoadedKilnConfig,
  secrets: string[],
  jobId: string,
): Promise<void> {
  try {
    retryJob(config, jobId, pageHost());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("No job ") ? 404 : 409;
    if (wantsJson(req)) sendJson(res, status, { error: message }, secrets);
    else sendHtml(res, status, renderMessagePage("Could not retry", message, config.boardTheme), secrets);
    return;
  }
  const job = findJob(config, jobId, true);
  if (wantsJson(req)) {
    sendJson(res, 200, { ok: true, job }, secrets);
    return;
  }
  redirect(res, redirectTarget(req));
}

function stopOrRemove(
  req: IncomingMessage,
  res: ServerResponse,
  config: LoadedKilnConfig,
  secrets: string[],
  jobId: string,
  kind: "cancel" | "remove",
): void {
  let body: Record<string, unknown>;
  try {
    if (kind === "cancel") {
      const result = cancelJob(config, jobId);
      body = { ok: true, outcome: result.outcome, ...(result.was ? { was: result.was } : {}), message: result.message };
    } else {
      const result = removeJob(config, jobId);
      body = { ok: true, removed: result.removed, ...(result.branch ? { branch: result.branch } : {}) };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("No job ") ? 404 : 409;
    const title = kind === "cancel" ? "Could not stop" : "Could not remove";
    if (wantsJson(req)) sendJson(res, status, { error: message }, secrets);
    else sendHtml(res, status, renderMessagePage(title, message, config.boardTheme), secrets);
    return;
  }
  if (wantsJson(req)) {
    sendJson(res, 200, kind === "cancel" ? { ...body, job: findJob(config, jobId, true) } : body, secrets);
    return;
  }
  redirect(res, kind === "remove" ? "/" : redirectTarget(req));
}

/** Run next, Hold, and Release. A refusal is `changed: false` with a message, not an error. */
function queueAction(
  req: IncomingMessage,
  res: ServerResponse,
  config: LoadedKilnConfig,
  secrets: string[],
  jobId: string,
  kind: "next" | "hold" | "release",
): void {
  let result: { changed: boolean; message: string };
  try {
    const run = kind === "next" ? prioritizeJob : kind === "hold" ? holdJob : releaseJob;
    result = run(config, jobId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.startsWith("No job ") ? 404 : 409;
    if (wantsJson(req)) sendJson(res, status, { error: message }, secrets);
    else sendHtml(res, status, renderMessagePage("Could not change the queue", message, config.boardTheme), secrets);
    return;
  }
  if (wantsJson(req)) {
    sendJson(res, 200, { ok: true, changed: result.changed, message: result.message, job: findJob(config, jobId, true) }, secrets);
    return;
  }
  redirect(res, redirectTarget(req));
}

/** The spec, log or findings text of a job, or why there is none. The path is read only inside the kiln directory. */
function textOf(config: LoadedKilnConfig, job: StatusJobView, kind: "spec" | "log" | "findings"): { error: string; title?: undefined; text?: undefined } | { error?: undefined; title: string; text: string } {
  if (kind === "findings") {
    if (job.workflow !== INVESTIGATION_WORKFLOW) return { error: "Not found." };
    if (!job.findingsPath) return { error: "No findings yet." };
  }
  const target = kind === "spec" ? job.specPath : kind === "log" ? job.logPath : job.findingsPath;
  if (!target) return { error: kind === "log" ? "No log yet." : "No spec." };
  const text = readInside(config.kilnDir, target);
  if (text === undefined) return { error: "That file is not in the kiln directory." };
  return { title: `${job.title} ${kind}`, text };
}

/** Why a step page cannot be shown, or what it needs. The step id reaches a file path, so it is checked first. */
function resolveStep(
  state: LiveConfig,
  jobRaw: string,
  stepRaw: string,
  view: string | null,
):
  | { error: { status: 400 | 404; message: string } }
  | { error?: undefined; detail: JobDetail; activity: ActivityFeed; runDir: string | undefined; stepId: string } {
  const config = state.config;
  const jobId = parseJobId(jobRaw);
  const job = jobId ? findJob(config, jobId) : undefined;
  if (!job) return { error: { status: 404, message: jobId ? `No job ${jobId}.` : "Not found." } };
  let stepId: string;
  try {
    stepId = decodeURIComponent(stepRaw);
  } catch {
    return { error: { status: 404, message: "Not found." } };
  }
  const noStep = { error: { status: 404 as const, message: `No step ${stepId}.` } };
  if (!STEP_NAME.test(stepId) || !job.steps.some((step) => step.id === stepId)) return noStep;
  if (view !== null && view !== "activity" && view !== "result") return { error: { status: 400, message: "view must be activity or result." } };
  const detail = detailDocument(state, job);
  const runDir = runDirOf(config, job);
  const activity = readRunActivity(runDir, {
    running: detail.job.state === "running" || detail.job.state === "approved",
    ...(job.logTail ? { logText: job.logTail } : {}),
  });
  if (!startedPhaseIds(detail.job, activity).has(stepId)) return noStep;
  return { detail, activity, runDir, stepId };
}

/**
 * The derived status of every job, shared by every page and poll for this long. Each read walks every job's
 * files (~120 ms for 25 jobs), and a screen polls two or three endpoints every 3 s, plus one job's page.
 * A click clears it (see `handle`), so what a page fetches after an action is never from before it.
 */
const STATUS_TTL_MS = 1_000;
const statusSnapshots = new Map<string, { at: number; value: KilnStatus }>();
let statusEventsStamp = "";

function currentStatus(config: LoadedKilnConfig, fresh = false): KilnStatus {
  // Any event appended since the snapshot (a CLI cancel, a tick, a click) ends it early; only files that
  // are written without an event, such as a run's session log, wait out the ttl.
  const stamp = fileStamp(eventsPath(config.kilnDir));
  const key = stamp ? `${stamp.mtimeMs}:${stamp.size}` : "none";
  if (fresh || key !== statusEventsStamp) statusSnapshots.clear();
  statusEventsStamp = key;
  return ttlCached(statusSnapshots, config.kilnDir, STATUS_TTL_MS, Date.now(), () => readStatus(config, undefined, pageHost()));
}

/** One job from the shared snapshot, not a walk of all of them. `fresh` for the read right after an action. */
function findJob(config: LoadedKilnConfig, jobId: string, fresh = false): StatusJobView | undefined {
  return currentStatus(config, fresh).jobs.find((job) => job.jobId === jobId);
}

/**
 * Host must be localhost or 127.0.0.1 on the bound port.
 * Browsers send Origin on POST. A cross-site page cannot use this server:
 * Origin, when present, has to be `http://127.0.0.1:<port>` or `http://localhost:<port>`.
 * Curl and other non-browser clients omit Origin and are allowed.
 * `Sec-Fetch-Site: cross-site` is rejected even when Origin is absent.
 */
export function originAllowed(req: IncomingMessage, port: number): boolean {
  if (!hostAllowed(req, port)) return false;
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite === "cross-site") return false;
  const origin = req.headers.origin;
  if (Array.isArray(origin)) return false;
  if (origin === undefined) return true;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function hostAllowed(req: IncomingMessage, port: number): boolean {
  const host = req.headers.host;
  if (typeof host !== "string") return false;
  const value = host.trim().toLowerCase();
  return value === `127.0.0.1:${port}` || value === `localhost:${port}`;
}

function redirectTarget(req: IncomingMessage): string {
  const referer = req.headers.referer;
  if (typeof referer !== "string") return "/";
  try {
    const url = new URL(referer);
    if (!url.pathname.startsWith("/") || url.pathname.startsWith("//")) return "/";
    return `${url.pathname}${url.search}`;
  } catch {
    return "/";
  }
}

/**
 * Answer a failed workflow file call. A refusal Kiln raised on purpose carries its own status and wording. Anything
 * else (a failed read, write or rename) could name absolute paths, so it gets a plain message.
 */
function sendWorkflowError(res: ServerResponse, error: unknown, secrets: string[]): void {
  const status = statusCode(error);
  const message = status !== undefined && error instanceof Error ? error.message : "Could not read or write the workflow files.";
  sendJson(res, status ?? 500, { error: message }, secrets);
}

/** A request body that is a JSON object, or undefined. */
function jsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function wantsJson(req: IncomingMessage): boolean {
  const accept = headerValue(req.headers.accept);
  if (accept.includes("application/json")) return true;
  return headerValue(req.headers["content-type"]).includes("application/json");
}

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.join(",");
  return value ?? "";
}

function parseJobId(raw: string): string | undefined {
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (!isJobId(id)) return undefined;
  return id;
}

function readInside(kilnDir: string, target: string): string | undefined {
  let root: string;
  try {
    root = realpathSync(resolve(kilnDir));
  } catch {
    return undefined;
  }
  // Compare the lexical path with the lexical kiln dir: realpath can add a prefix
  // (macOS tmp dirs live under /private/var), so checking it against `root` would reject every file.
  const lexicalRoot = resolve(kilnDir);
  const resolved = resolve(target);
  if (resolved !== lexicalRoot && !resolved.startsWith(lexicalRoot + sep)) return undefined;
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    return undefined;
  }
  if (real !== root && !real.startsWith(root + sep)) return undefined;
  const text = readFileSync(real, "utf8");
  if (text.length <= TEXT_LIMIT) return text;
  return `showing the last ${TEXT_LIMIT} characters\n\n${text.slice(text.length - TEXT_LIMIT)}`;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > BODY_LIMIT) {
      const error = new Error("Request body is too large.");
      (error as { statusCode?: number }).statusCode = 413;
      throw error;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function csrfOk(expected: string, req: IncomingMessage, body: string): boolean {
  const header = req.headers["x-kiln-csrf"];
  const fromHeader = typeof header === "string" ? header : undefined;
  let fromForm: string | undefined;
  if (headerValue(req.headers["content-type"]).includes("application/x-www-form-urlencoded")) {
    fromForm = new URLSearchParams(body).get("csrf") ?? undefined;
  }
  const provided = fromHeader || fromForm;
  if (!provided) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function putSettings(req: IncomingMessage, res: ServerResponse, state: LiveConfig, raw: string): Promise<void> {
  const secrets = state.secrets;
  if (!headerValue(req.headers["content-type"]).includes("application/json")) {
    sendJson(res, 400, { error: "Content-Type must be application/json." }, secrets);
    return;
  }
  let parsed: unknown;
  if (!raw.trim()) {
    sendJson(res, 400, { error: "Request body must be a JSON object." }, secrets);
    return;
  }
  try {
    parsed = JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: "Request body is not JSON." }, secrets);
    return;
  }
  const result = saveSettings(state.config.configPath, parsed, homedir());
  if (!result.ok) {
    sendJson(res, result.status, result.body, secrets);
    return;
  }
  state.mtimeMs = -1;
  state.size = -1;
  refreshLiveConfig(state);
  sendJson(res, 200, { ...result.document, ...settingsStatus(state.config) }, state.secrets);
}

async function createJob(req: IncomingMessage, res: ServerResponse, state: LiveConfig, raw: string): Promise<void> {
  const secrets = state.secrets;
  if (!headerValue(req.headers["content-type"]).includes("application/json")) {
    sendJson(res, 400, { error: "Content-Type must be application/json." }, secrets);
    return;
  }
  let parsed: unknown;
  if (!raw.trim()) {
    sendJson(res, 400, { error: "Request body must be a JSON object." }, secrets);
    return;
  }
  try {
    parsed = JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: "Request body is not JSON." }, secrets);
    return;
  }
  try {
    const result = await intakeJobs(state.config, parsed);
    sendJson(res, 200, result, state.secrets);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(res, statusCode(error) ?? 400, { error: message }, state.secrets);
  }
}

function openLiveConfig(config: LoadedKilnConfig): LiveConfig {
  const file = fileStamp(config.configPath);
  return {
    config,
    secrets: secretValues(config),
    mtimeMs: file?.mtimeMs ?? 0,
    size: file?.size ?? -1,
  };
}

/**
 * Re-read the kiln config when the file's mtime or size changed.
 * A file that does not parse keeps the last good config and records `configError`.
 * The failed stamp is not stored, so the next request tries again.
 */
function refreshLiveConfig(state: LiveConfig): void {
  const path = state.config.configPath;
  const file = fileStamp(path);
  if (!file) {
    state.configError = redact(
      `Could not read kiln config ${path}: the file is missing.`,
      redactSecrets(state, path),
    );
    return;
  }
  if (file.mtimeMs === state.mtimeMs && file.size === state.size) return;
  try {
    const next = loadKilnConfig(path);
    state.config = next;
    statusSnapshots.clear();
    state.secrets = secretValues(next);
    state.configError = undefined;
    state.mtimeMs = file.mtimeMs;
    state.size = file.size;
    appendEvent(next.kilnDir, {
      job_id: null,
      event: "config.reloaded",
      properties: {},
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const named = message.includes(path) ? message : `${path}: ${message}`;
    state.configError = redact(named, redactSecrets(state, path));
  }
}

function fileStamp(path: string): { mtimeMs: number; size: number } | undefined {
  try {
    const stat = statSync(path);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return undefined;
  }
}

/** Last good secrets, plus a token sitting in a file that failed to load. */
function redactSecrets(state: LiveConfig, configPath: string): string[] {
  const secrets = [...state.secrets];
  const disk = tokenFromDisk(configPath);
  if (disk && !secrets.includes(disk)) secrets.push(disk);
  return secrets;
}

function tokenFromDisk(configPath: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { jira?: { apiToken?: unknown } };
    const token = parsed.jira?.apiToken;
    if (typeof token !== "string") return undefined;
    const trimmed = token.trim();
    return trimmed.length >= 8 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

function repoList(config: LoadedKilnConfig): ServeRepo[] {
  return Object.entries(config.repos)
    .map(([name, repo]) => ({ name, path: repo.path, hasTest: Boolean(repo.test?.trim()) }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** What the Add job drawer offers: the repos, the workflows (and which need a test command), and the open jobs to run after (not cancelled: a cancelled upstream is never met). */
function intakeDocument(state: LiveConfig) {
  const status = currentStatus(state.config);
  const needTest = new Set(workflowNamesNeedingTest(state.config.overlay.workflowsDir));
  return {
    repos: repoList(state.config),
    workflows: listWorkflowNames(state.config.overlay.workflowsDir).map((name) => ({ name, needsTest: needTest.has(name) })),
    open: status.jobs.filter((job) => job.state !== "done" && job.state !== "cancelled").map((job) => ({ jobId: job.jobId, title: job.title })),
  };
}

function statusDocument(state: LiveConfig): unknown {
  const spend = spendFor(state.config.kilnDir, state.config.dailyDollarCap);
  return {
    ...currentStatus(state.config),
    repos: repoList(state.config),
    configError: state.configError ?? null,
    paused: isPaused(state.config.kilnDir),
    spend: { day: spend.day, usd: spend.usd, cap: spend.cap, blocked: spend.blocked },
  };
}

/** Grouped step ids for each job in flight, from its run folder, for the Pipeline list rows' phase chains. */
function activePhasePlans(config: LoadedKilnConfig, jobs: readonly StatusJobView[], board: BoardDocument): Record<string, string[][]> {
  const active = new Set(board.repos.flatMap((group) => group.jobs).filter((job) => job.column === "running" || job.column === "needs-you" || job.column === "needs-hand").map((job) => job.jobId));
  const plans: Record<string, string[][]> = {};
  for (const job of jobs) {
    if (!active.has(job.jobId)) continue;
    const runDir = runDirOf(config, job);
    if (runDir) plans[job.jobId] = groupsFromPlan(planOf(runDir));
  }
  return plans;
}

function runDirOf(config: LoadedKilnConfig, job: StatusJobView): string | undefined {
  const runId = job.runId;
  const checkout = config.repos[job.repo]?.path;
  if (!runId || !checkout || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) return undefined;
  return join(checkout, ".runs", runId);
}

function pipelinePayload(state: LiveConfig): PipelineView {
  const status = currentStatus(state.config);
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  const board = buildBoard(status.jobs, events, (job) => doneDiffFiles(state, job, events));
  return buildPipelineView(allJobs(board), { stallTimeoutMs: state.config.stallTimeoutMs }, statsDocument(state, "today"), activePhasePlans(state.config, status.jobs, board));
}

function inboxPayload(state: LiveConfig): InboxView {
  const status = currentStatus(state.config);
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  const raw = new Map(status.jobs.map((job) => [job.jobId, job]));
  return buildInboxView(allJobs(buildBoard(status.jobs, events)), (job) => {
    const source = raw.get(job.jobId);
    return source ? inboxExtras(state, source, events) : {};
  });
}

/** What an Inbox row reads beyond the board: the approver and evidence artifacts, the branch's diff, the run's length. */
function inboxExtras(state: LiveConfig, job: StatusJobView, events: ReturnType<typeof readEvents>): InboxExtras {
  const set = readRunArtifacts(runDirOf(state.config, job));
  const entries = [...set.start, ...(set.rounds[0]?.entries ?? [])];
  const approver = entries.find((entry) => entry.kind === "approver");
  const evidence = entries.find((entry) => entry.kind === "evidence")?.claims;
  const files = doneDiffFiles(state, job, events);
  const { runMs } = doneMetrics({ jobId: job.jobId, costUsd: null, prNumber: job.prNumber }, events);
  return {
    ...(approver ? { approver: { decision: approver.chip, reason: approver.body } } : {}),
    ...(evidence ? { evidence } : {}),
    ...(files
      ? { diff: { added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0), files: files.length } }
      : {}),
    ...(runMs !== undefined ? { runMs } : {}),
  };
}

function boardPayload(state: LiveConfig): unknown {
  const status = currentStatus(state.config);
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  const spend = spendFor(state.config.kilnDir, state.config.dailyDollarCap);
  return {
    ...buildBoard(status.jobs, events),
    paused: isPaused(state.config.kilnDir),
    spend,
    spendText: formatSpend(spend),
    sandbox: sandboxTargets(state.config)[0]?.mode ?? "off",
    tickSeconds: state.tickSeconds ?? null,
    version: kilnVersion(),
    configError: state.configError ?? null,
  };
}

function statsDocument(state: LiveConfig, window: StatWindow) {
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  return statsFor(events, {
    window,
    ...(state.config.dailyDollarCap !== undefined ? { cap: state.config.dailyDollarCap } : {}),
  });
}

function reportDocument(state: LiveConfig) {
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  return dayReport(events, state.config.dailyDollarCap !== undefined ? { cap: state.config.dailyDollarCap } : {});
}

function unseenDocument(state: LiveConfig, seenValues: string[]) {
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  const board = buildBoard(currentStatus(state.config).jobs, events);
  return unseenChanges(events, parseSeenQuery(seenValues), new Set(board.inbox.map((job) => job.jobId)));
}

/**
 * A finished job's branch diff does not change, so the Done card reads it once
 * per job id in this process. A failed read is remembered too and leaves the
 * diff and file count off the card.
 */
const doneDiffMemo = new Map<string, DiffFile[] | null>();

function doneDiffFiles(state: LiveConfig, job: StatusJobView, events: ReturnType<typeof readEvents>): DiffFile[] | undefined {
  const key = `${job.repo}\u0000${job.jobId}`;
  const cached = doneDiffMemo.get(key);
  if (cached !== undefined) return cached ?? undefined;
  const repo = state.config.repos[job.repo];
  const branch = branchOf(job, events);
  const base = prBase(events, job.jobId);
  let files: DiffFile[] | undefined;
  try {
    files = repo && branch && base ? readDiffFiles(repo.path, base, branch) : undefined;
  } catch {
    files = undefined;
  }
  doneDiffMemo.set(key, files ?? null);
  return files;
}

function detailDocument(state: LiveConfig, job: StatusJobView) {
  const events = readEvents(state.config.kilnDir, { warn: () => {} });
  const repo = state.config.repos[job.repo];
  const branch = branchOf(job, events);
  const base = prBase(events, job.jobId);
  const range = changeRange(state, job, events);
  const commits = repo && range ? readBranchCommits(repo.path, range.branch) : repo && branch ? readBranchCommits(repo.path, branch) : [];
  const diff = repo && range ? readDiffStat(repo.path, range.base, range.branch) : undefined;
  const files = repo && range ? readDiffFiles(repo.path, range.base, range.branch) : undefined;
  const issue = jobIssue(state.config, job.jobId);
  const localBranch = job.runId && branch ? `yak/${job.runId}` : undefined;
  const removedBranch = repo && localBranch && !localBranchExists(repo.path, localBranch) ? localBranch : undefined;
  // Only an open pull request: the snapshot of a merged or closed one is the last read, not the truth.
  const read =
    repo && job.prNumber && (job.state === "in-review" || job.state === "needs-human")
      ? pullRequestSnapshots.get(snapshotKey(repo.path, job.prNumber))
      : undefined;
  return jobDetail({
    job,
    events,
    maxFixRounds: repo?.maxFixRounds ?? state.config.maxFixRounds,
    commits,
    ...(issue ? { issue } : {}),
    ...(diff ? { diffStat: diff } : {}),
    ...(files ? { diffFiles: files } : {}),
    ...(range ? { reviewRange: range } : {}),
    ...(removedBranch ? { removedBranch } : {}),
    ...(read ? { pullRequest: pullRequestPanel(read.snapshot, read.at, reviewBotsFor(state.config, job.repo)) } : {}),
  });
}

/**
 * The `base...branch` a diff compares. After a pull request opens, its recorded branch and base.
 * Before that (at the approve gate) the local `yak/<run id>` against origin's default or the repo's
 * configured base, read from local refs only.
 */
function changeRange(state: LiveConfig, job: StatusJobView, events: ReturnType<typeof readEvents>): ReviewRange | undefined {
  const repo = state.config.repos[job.repo];
  if (!repo) return undefined;
  const branch = branchOf(job, events);
  const base = prBase(events, job.jobId);
  if (branch && base) return { branch, base };
  // ponytail: a stacked job's base is its upstream branch, not resolved here. Add when stacked reviews need it.
  if (!job.runId || job.stack) return undefined;
  const local = `yak/${job.runId}`;
  if (!localBranchExists(repo.path, local)) return undefined;
  const origin = repo.base ? `origin/${repo.base}` : readOriginHead(repo.path);
  return origin ? { branch: local, base: origin } : undefined;
}

function prBase(events: ReturnType<typeof readEvents>, jobId: string): string | undefined {
  let base: string | undefined;
  for (const event of events) {
    if (event.job_id === jobId && event.event === "pr.opened") base = event.properties.base;
  }
  return base;
}

function jobIssue(config: LoadedKilnConfig, jobId: string): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(config.jobsDir, `${jobBasename(jobId)}.json`), "utf8")) as { issue?: unknown };
    return typeof raw.issue === "string" ? raw.issue : undefined;
  } catch {
    return undefined;
  }
}

function statusCode(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null && "statusCode" in error) {
    const code = error.statusCode;
    if (typeof code === "number") return code;
  }
  return undefined;
}

function sendHtml(res: ServerResponse, status: number, html: string, secrets: string[]): void {
  const body = redact(html, secrets);
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    Connection: "close",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // data: is the inlined SVG favicon. default-src 'none' would block it.
    "Content-Security-Policy":
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'self'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "same-origin",
  });
  res.end(body);
}

/** The React shell loads its bundle from /assets/app, so scripts and styles may come from this origin. */
function sendUiShell(res: ServerResponse, html: string, secrets: string[]): void {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    Connection: "close",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "same-origin",
  });
  res.end(redact(html, secrets));
}

function sendJson(res: ServerResponse, status: number, value: unknown, secrets: string[]): void {
  const body = redact(`${JSON.stringify(value, null, 2)}\n`, secrets);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    Connection: "close",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { Location: location, Connection: "close", "Cache-Control": "no-store" });
  res.end();
}

function secretValues(config: LoadedKilnConfig): string[] {
  const values = [
    config.jira?.apiToken,
    process.env.JIRA_API_TOKEN,
    process.env.CLAUDE_CODE_OAUTH_TOKEN,
    process.env.ANTHROPIC_API_KEY,
  ];
  const found: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed && trimmed.length >= 8 && !found.includes(trimmed)) found.push(trimmed);
  }
  return found;
}

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join("[redacted]");
  return out;
}
