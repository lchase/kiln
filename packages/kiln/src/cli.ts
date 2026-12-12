#!/usr/bin/env node
import { addRepo, renderRepoList, resolveKilnConfig } from "./config.js";
import { renderSandboxStatus, runSandboxBuild } from "./sandbox.js";
import {
  answerJob,
  cancelJob,
  cancelQueuedJobs,
  cleanWorktrees,
  holdJob,
  prioritizeJob,
  releaseJob,
  removeJob,
  renderQueue,
  retryJob,
  reviseJob,
  runStatus,
  runTick,
} from "./driver.js";
import { productionHost } from "./host.js";
import { pauseFactory, resumeFactory } from "./rails.js";
import { parseSince, renderLedgerFile } from "./ledger.js";
import { postResultToJira } from "./jira-post.js";
import { startServe } from "./serve.js";
import { addFromFile } from "./intake/file.js";
import { addFromJira } from "./intake/jira.js";
import { addFromPrompt } from "./intake/prompt.js";
import { importTickets } from "./intake/tickets.js";
import { renderAddedJob } from "./jobs.js";
import { assertJobId } from "./paths.js";
import { formatVersionReport } from "./version.js";

function usage(): never {
  console.error(
    [
      "Usage: kiln repo add <name> <path> [--test <cmd>] [--deliver local|pr] [--base <branch>] [--config <file>]",
      "       kiln repo list [--config <file>]",
      "       kiln add <workflow> --repo <name> (--spec <file.md> | --prompt <text> | --jira <KEY or URL>) [--title <text>] [--issue <KEY>] [--after <jobId>]... [--stack] [--dry-run] [--config <file>]",
      "       kiln import <dir> --repo <name> [--workflow <name>] [--context <file.md>] [--stack] [--dry-run] [--config <file>]",
      "       kiln post-result <jobId> [--config <file>]",
      "       kiln tick [--config <file>]",
      "       kiln status [jobId] [--config <file>]",
      "       kiln approve <jobId> [--config <file>]",
      "       kiln reject <jobId> [--config <file>]",
      "       kiln revise <jobId> --note <text> [--config <file>]",
      "       kiln retry <jobId> [--config <file>]",
      "       kiln cancel --queued [--repo <name>] [--workflow <name>] [--config <file>]",
      "       kiln cancel <jobId> [--config <file>]",
      "       kiln remove <jobId> [--config <file>]",
      "       kiln next <jobId> [--config <file>]",
      "       kiln hold <jobId> [--config <file>]",
      "       kiln release <jobId> [--config <file>]",
      "       kiln queue [--config <file>]",
      "       kiln clean [--apply] [--repo <name>] [--config <file>]",
      "       kiln pause [--config <file>]",
      "       kiln resume [--config <file>]",
      "       kiln ledger [--since 7d] [--repo <name>] [--config <file>]",
      "       kiln sandbox [build] [--config <file>]",
      "       kiln serve [--port 4100] [--tick <seconds>|--no-tick] [--config <file>]",
      "       kiln --version",
      "",
      "repo add registers a checkout and prints the deliver mode (default local)",
      "and how to change it. Adding an existing name updates that repo in place.",
      "A relative path is stored absolute, resolved from the working directory.",
      "~ is expanded from the home directory.",
      "",
      "Config, jobs, logs, events, and deliveries live in one kiln home: --config <file>",
      "if given, otherwise $KILN_HOME/kiln.config.json when KILN_HOME is set,",
      "otherwise ~/.kiln/kiln.config.json. repo add creates that directory.",
      "Run kiln repo add <name> <path> from any directory. A leftover",
      "./.kiln/kiln.config.json is an error until you mv ./.kiln ~/.kiln,",
      "pass --config <file>, or set KILN_HOME.",
      "",
      "add writes one job from a spec file, from --prompt text (--prompt - reads stdin),",
      "or from a Jira Cloud issue (--jira PROJ-123 or a browse URL). Pass one of those, not more.",
      "--title and --issue are not needed with --jira. The title is the issue summary",
      "(--title overrides it). The stored issue is the key. --issue, if passed, must match.",
      "--issue KEY stores an issue id (KEY-123) on a spec or prompt. With deliver=pr the draft title",
      "defaults to [KEY] title. A job with no issue keeps its title.",
      "The repo must already exist. The workflow is workflows/<name>.yaml in the",
      "package or in the kiln home. A local file cannot reuse a shipped name.",
      "--after names jobs that must be done before this one launches. --stack waits",
      "for one upstream to land and opens the pull request against that branch.",
      "--stack cannot target an investigation job: that workflow does not land a branch.",
      "A Jira Blocks link where this issue is blocked by another key is included",
      "when a kiln job for that key already exists.",
      "--dry-run with --jira prints the job and writes nothing. Running add again",
      "for the same Jira key prints the existing job id and creates nothing.",
      "A browse URL whose host differs from the configured Jira base URL is rejected.",
      "",
      "import reads a directory of NN-slug.md tickets and writes one job per file.",
      "Blocked-by becomes dependsOn. Re-running the same directory does not duplicate jobs.",
      "--dry-run prints the jobs and writes nothing.",
      "",
      "tick launches at most one ready job. After merged, dependencies must be done.",
      "Stacked jobs launch once the upstream has landed. deliver=pr then pushes",
      "yak/<run-id> and opens a draft pull request. An investigation is done when",
      "its gate is approved. It does not open a pull request. status prints the",
      "derived state, and the findings path once an investigation is approved.",
      "post-result writes an approved investigation back to the Jira issue it came from:",
      "one formatted comment and the findings attached as a markdown file. The investigation",
      "workflow runs it after approval. Run it again to retry, and it posts only what is missing.",
      "It uses the same Jira credentials as add, and the token needs permission to comment and attach.",
      "approve and reject answer the human gate. Approving a review draft posts",
      "it as a pull request comment and does not approve or merge that pull request.",
      "retry launches a failed or dead",
      "job again, the same way tick launches, and clears the attempt ledger.",
      "A landed job that only failed to open its pull request is delivered again.",
      "A running job with no yak event, log output, or agent session output for",
      "stallTimeoutMs (default 15 minutes; 0 disables it) is killed and retried.",
      "A crash, a non-zero exit, or a process that is already gone when tick or",
      "serve starts (orphaned) retries after 10s, 20s, 40s, and so on, capped at",
      "5 minutes, up to maxAttempts",
      "A rejected Claude login (401 or an invalid bearer token) is auth-failed and is not retried.",
      "(default 3, overridable per repo). Hitting the cap is a budget failure and the",
      "job needs a person. The same failure fingerprint stops the job after",
      "maxSameFingerprint (default 3). A test, build, or type error is not retried.",
      "A rejected gate is not retried. revise sends the job around again with the",
      "note in the next prompt. pause stops new runs until resume. In-flight runs",
      "finish. A daily dollar cap, when set, does the same once today's recorded",
      "spend reaches it. ledger prints that spend.",
      "Attempts are files under the kiln home, not fields on the job.",
      "Events are one JSON line each in <kiln-home>/events.jsonl. A write",
      "failure is reported and does not stop the job. kiln ledger counts",
      "human interventions from that log: a rejected gate, a manual retry,",
      "an edit noted on a gate, and a needs-human stop. --since 7d (or 12h,",
      "30m, 45s, or an ISO time) keeps events at or after that time. --repo",
      "limits the count to one registered repo name.",
      "Once a pull request is open, tick watches it. A failed check or a review",
      "that requests changes starts a fix on that same branch, up to maxFixRounds",
      "(default 2). Kiln does not merge, approve, or comment. Past that bound the",
      "job is needs-human with reason feedback-exhausted.",
      "Triggers in the kiln config start work without kiln add. A cron fires",
      "on the serve tick in local time, once per slot, and once on startup",
      "when a slot was missed. Jira polls are per repo. Kiln-owned pull",
      "request activity uses the same read as the fix loop. A failed fire",
      "waits for the next slot. Pause and the daily cap skip the fire.",
      "review-requests only picks pull requests labeled kiln-review, unless",
      "the trigger sets label (repos.<name>.reviewLabel overrides that repo).",
      "One fire creates at most 3 new review jobs, and at most 5 review jobs",
      "may be queued or running. The rest are skipped until a later fire.",
      "kiln cancel --queued cancels jobs that have not started. It does not",
      "delete branches. A second cancel changes nothing.",
      "kiln cancel <jobId> stops one job whatever it is doing: a running run's",
      "process tree is killed and not retried, a gate is closed without an answer,",
      "and an in-review pull request is left open and no longer watched.",
      "Branches stay; the next tick removes the worktree. Done and rejected jobs are left alone.",
      "kiln remove <jobId> deletes Kiln's records for a job that is not running,",
      "gated, or in review and that no other job depends on. The event log keeps",
      "its history plus job.removed. Git is untouched; the branch name is printed.",
      "Each tick removes a run's worktree (.yak/worktrees/<run-id>) once nothing will",
      "use it again: done, rejected, cancelled, failed, replaced by a retry, or landed",
      "and pushed. Uncommitted changes are first committed to yak/<run-id> (never",
      "pushed). The branch is deleted only when its tip is on a remote or in the base.",
      "keepWorktrees: true in the config turns that off. kiln clean lists every",
      "worktree, its size, owner, and what would happen, and changes nothing.",
      "--apply removes the removable ones. A worktree no Kiln job owns is left alone.",
      "kiln next <jobId> moves a job that has not started to the front of the queue;",
      "the most recent move goes first. A blocked job keeps its place and launches",
      "first once its dependencies are done. kiln hold <jobId> keeps a job that has",
      "not started from launching or retrying, across restarts, without taking a",
      "slot, until kiln release <jobId>. A running or finished job is refused, and a",
      "repeat writes nothing. kiln queue prints the jobs that have not started in",
      "launch order: position, id, repo, title, and why it is there.",
      "",
      "serve listens on 127.0.0.1. The page is a board of workflow stages:",
      "queued, spec, build, review, approve, land, PR review, Done (landed locally),",
      "Merged (pull request), and needs human. An empty board shows Done.",
      "Empty stages collapse. Approve, reject, retry, and Add job call the same",
      "functions as the CLI. Settings edits repos and the global limits in the",
      "config file and writes it without a restart. POST and PUT send the page's",
      "CSRF token. A request whose",
      "Origin or Host is not this localhost port is rejected. Before each",
      "request and each tick, serve re-reads the kiln config when the file's",
      "mtime or size changed. A file that fails to load keeps the last good",
      "config. A tick runs every 30 seconds unless --no-tick is set, using the",
      "tick lock. Startup prints the kiln and yak versions, Node, the kiln home,",
      "the board URL, the tick interval, pause, and sandbox mode, then a count of",
      "local workflows, prompt overrides, and skill directories.",
      "kiln --version (and kiln -v) prints the kiln version and the yak version.",
      "",
      "sandbox prints the resolved mode, allowlist, and anything missing before a",
      "sandboxed run can start. sandbox build builds the yak agent and proxy images",
      "and installs git into the agent image. Sandbox mode stays off until the kiln",
      "config sets it. A run that fails with yak reason sandbox-error is not retried.",
    ].join("\n"),
  );
  process.exit(2);
}

interface FlagBag {
  positionals: string[];
  configPath?: string;
  test?: string;
  repo?: string;
  spec?: string;
  prompt?: string;
  jira?: string;
  title?: string;
  issue?: string;
  workflow?: string;
  context?: string;
  dryRun: boolean;
  apply: boolean;
  stack: boolean;
  queued: boolean;
  deliver?: "local" | "pr";
  base?: string;
  after: string[];
  port?: number;
  tickSeconds?: number;
  noTick: boolean;
  since?: string;
  note?: string;
}

function parseFlags(argv: string[]): FlagBag {
  const bag: FlagBag = { positionals: [], after: [], dryRun: false, apply: false, stack: false, noTick: false, queued: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--config") {
      if (!next || next.startsWith("--")) usage();
      bag.configPath = next;
      i += 1;
      continue;
    }
    if (flag === "--test") {
      if (!next || next.startsWith("--")) usage();
      bag.test = next;
      i += 1;
      continue;
    }
    if (flag === "--repo") {
      if (!next || next.startsWith("--")) usage();
      bag.repo = next;
      i += 1;
      continue;
    }
    if (flag === "--spec") {
      if (!next || next.startsWith("--")) usage();
      bag.spec = next;
      i += 1;
      continue;
    }
    if (flag === "--prompt") {
      if (!next || next.startsWith("--")) usage();
      bag.prompt = next;
      i += 1;
      continue;
    }
    if (flag === "--jira") {
      if (!next || next.startsWith("--")) usage();
      bag.jira = next;
      i += 1;
      continue;
    }
    if (flag === "--workflow") {
      if (!next || next.startsWith("--")) usage();
      bag.workflow = next;
      i += 1;
      continue;
    }
    if (flag === "--context") {
      if (!next || next.startsWith("--")) usage();
      bag.context = next;
      i += 1;
      continue;
    }
    if (flag === "--dry-run") {
      bag.dryRun = true;
      continue;
    }
    if (flag === "--apply") {
      bag.apply = true;
      continue;
    }
    if (flag === "--title") {
      if (!next || next.startsWith("--")) usage();
      bag.title = next;
      i += 1;
      continue;
    }
    if (flag === "--issue") {
      if (!next || next.startsWith("--")) usage();
      bag.issue = next;
      i += 1;
      continue;
    }
    if (flag === "--after") {
      if (!next || next.startsWith("--")) usage();
      bag.after.push(next);
      i += 1;
      continue;
    }
    if (flag === "--stack") {
      bag.stack = true;
      continue;
    }
    if (flag === "--queued") {
      bag.queued = true;
      continue;
    }
    if (flag === "--deliver") {
      if (next !== "local" && next !== "pr") usage();
      bag.deliver = next;
      i += 1;
      continue;
    }
    if (flag === "--base") {
      if (!next || next.startsWith("--")) usage();
      bag.base = next;
      i += 1;
      continue;
    }
    if (flag === "--port") {
      if (!next || !/^\d+$/.test(next)) usage();
      const port = Number(next);
      if (port > 65535) usage();
      bag.port = port;
      i += 1;
      continue;
    }
    if (flag === "--tick") {
      if (!next || !/^[1-9]\d*$/.test(next)) usage();
      const seconds = Number(next);
      if (seconds > 86_400) usage();
      bag.tickSeconds = seconds;
      i += 1;
      continue;
    }
    if (flag === "--no-tick") {
      bag.noTick = true;
      continue;
    }
    if (flag === "--note") {
      if (!next || next.startsWith("--")) usage();
      bag.note = next;
      i += 1;
      continue;
    }
    if (flag === "--since") {
      if (!next || next.startsWith("--")) usage();
      bag.since = next;
      i += 1;
      continue;
    }
    if (flag?.startsWith("--")) usage();
    if (flag !== undefined) bag.positionals.push(flag);
  }
  return bag;
}

function rejectServeFlags(flags: FlagBag, options: { since?: boolean } = {}): void {
  if (flags.port !== undefined || flags.tickSeconds !== undefined || flags.noTick) usage();
  if (options.since !== false && flags.since) usage();
}

function repoCommand(argv: string[]): void {
  const sub = argv[0];
  const flags = parseFlags(argv.slice(1));
  rejectServeFlags(flags);
  if (sub === "list") {
    if (flags.positionals.length !== 0 || hasIntakeFlags(flags) || flags.test || flags.deliver || flags.base) usage();
    const config = resolveKilnConfig({ configPath: flags.configPath });
    process.stdout.write(renderRepoList(config));
    return;
  }
  if (sub === "add") {
    const name = flags.positionals[0];
    const repoPath = flags.positionals[1];
    if (!name || !repoPath || flags.positionals.length !== 2 || hasIntakeFlags(flags)) usage();
    process.stdout.write(
      addRepo({
        configPath: flags.configPath,
        name,
        repoPath,
        ...(flags.test !== undefined ? { test: flags.test } : {}),
        ...(flags.deliver !== undefined ? { deliver: flags.deliver } : {}),
        ...(flags.base !== undefined ? { base: flags.base } : {}),
      }),
    );
    return;
  }
  usage();
}

async function addCommand(argv: string[]): Promise<void> {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const workflow = flags.positionals[0];
  const selected = [flags.spec !== undefined, flags.prompt !== undefined, flags.jira !== undefined].filter(Boolean).length;
  if (
    !workflow ||
    flags.positionals.length !== 1 ||
    !flags.repo ||
    selected !== 1 ||
    flags.test ||
    flags.workflow ||
    flags.context ||
    flags.deliver ||
    flags.base ||
    (flags.dryRun && flags.jira === undefined)
  ) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  if (flags.jira !== undefined) {
    const result = await addFromJira(config, {
      workflow,
      repo: flags.repo,
      key: flags.jira,
      ...(flags.title !== undefined ? { title: flags.title } : {}),
      ...(flags.issue !== undefined ? { issue: flags.issue } : {}),
      dependsOn: flags.after,
      ...(flags.stack ? { stack: true } : {}),
      dryRun: flags.dryRun,
    });
    process.stdout.write(result.report);
    if (result.warnings.length > 0) process.stderr.write(`${result.warnings.join("\n")}\n`);
    return;
  }
  const { job, jsonPath } =
    flags.spec !== undefined
      ? addFromFile(config, {
          workflow,
          repo: flags.repo,
          specPath: flags.spec,
          ...(flags.title !== undefined ? { title: flags.title } : {}),
          ...(flags.issue !== undefined ? { issue: flags.issue } : {}),
          dependsOn: flags.after,
          ...(flags.stack ? { stack: true } : {}),
          cwd: process.cwd(),
        })
      : addFromPrompt(config, {
          workflow,
          repo: flags.repo,
          prompt: flags.prompt ?? "",
          ...(flags.title !== undefined ? { title: flags.title } : {}),
          ...(flags.issue !== undefined ? { issue: flags.issue } : {}),
          dependsOn: flags.after,
          ...(flags.stack ? { stack: true } : {}),
        });
  process.stdout.write(renderAddedJob(job, jsonPath));
}

function importCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const dir = flags.positionals[0];
  if (
    !dir ||
    flags.positionals.length !== 1 ||
    !flags.repo ||
    flags.spec ||
    flags.prompt ||
    flags.title ||
    flags.issue ||
    flags.after.length > 0 ||
    flags.test ||
    flags.deliver ||
    flags.base
  ) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const result = importTickets(config, {
    dir,
    repo: flags.repo,
    ...(flags.workflow !== undefined ? { workflow: flags.workflow } : {}),
    ...(flags.context !== undefined ? { contextPath: flags.context } : {}),
    dryRun: flags.dryRun,
    ...(flags.stack ? { stack: true } : {}),
    cwd: process.cwd(),
  });
  process.stdout.write(result.report);
  if (result.warnings.length > 0) process.stderr.write(`${result.warnings.join("\n")}\n`);
}

function sandboxCommand(argv: string[]): void {
  const build = argv[0] === "build";
  const flags = parseFlags(build ? argv.slice(1) : argv);
  rejectServeFlags(flags);
  if (flags.positionals.length !== 0 || flags.test || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  if (build) {
    runSandboxBuild();
    process.stdout.write("built yak-agent-sandbox:latest and yak-agent-sandbox-proxy:latest\n");
    return;
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(renderSandboxStatus(config));
}

function tickCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  if (flags.positionals.length !== 0 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(runTick(config, productionHost()));
}

function statusCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  if (flags.positionals.length > 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(runStatus(config, flags.positionals[0]));
}

function cancelCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  if (!flags.queued) {
    const jobId = flags.positionals[0];
    if (!jobId || flags.positionals.length !== 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base) {
      usage();
    }
    assertJobId(jobId);
    const config = resolveKilnConfig({ configPath: flags.configPath });
    process.stdout.write(`${cancelJob(config, jobId).message}\n`);
    return;
  }
  if (
    flags.positionals.length !== 0 ||
    flags.test ||
    flags.spec ||
    flags.prompt ||
    flags.jira ||
    flags.title ||
    flags.issue ||
    flags.context ||
    flags.dryRun ||
    flags.stack ||
    flags.after.length > 0 ||
    flags.deliver ||
    flags.base ||
    flags.note
  ) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const result = cancelQueuedJobs(config, {
    ...(flags.repo ? { repo: flags.repo } : {}),
    ...(flags.workflow ? { workflow: flags.workflow } : {}),
  });
  if (result.cancelled.length === 0) {
    process.stdout.write("cancelled 0\n");
    return;
  }
  process.stdout.write(`${result.cancelled.map((id) => `cancelled ${id}`).join("\n")}\n`);
}

function removeCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const jobId = flags.positionals[0];
  if (!jobId || flags.positionals.length !== 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base) {
    usage();
  }
  assertJobId(jobId);
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const result = removeJob(config, jobId);
  const branch = result.branch
    ? `branch ${result.branch} left in place; delete it with git branch -D ${result.branch}`
    : "no branch";
  process.stdout.write(`removed ${jobId}\n${branch}\n`);
}

function cleanCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const { repo, ...rest } = flags;
  if (flags.positionals.length !== 0 || flags.test || flags.note || hasIntakeFlags(rest) || flags.deliver || flags.base) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(
    cleanWorktrees(config, { apply: flags.apply, ...(repo ? { repo } : {}) }, productionHost()),
  );
}

function queueActionCommand(action: "next" | "hold" | "release", argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const jobId = flags.positionals[0];
  if (!jobId || flags.positionals.length !== 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.queued) {
    usage();
  }
  assertJobId(jobId);
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const run = action === "next" ? prioritizeJob : action === "hold" ? holdJob : releaseJob;
  process.stdout.write(`${run(config, jobId).message}\n`);
}

function queueCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  if (flags.positionals.length !== 0 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.queued) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(renderQueue(config));
}

function retryCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const jobId = flags.positionals[0];
  if (!jobId || flags.positionals.length !== 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(retryJob(config, jobId));
}

function ledgerCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags, { since: false });
  if (
    flags.positionals.length !== 0 ||
    flags.test ||
    flags.spec ||
    flags.prompt ||
    flags.jira ||
    flags.title ||
    flags.issue ||
    flags.workflow ||
    flags.context ||
    flags.dryRun ||
    flags.stack ||
    flags.after.length > 0 ||
    flags.deliver ||
    flags.base
  ) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const since = flags.since ? parseSince(flags.since) : undefined;
  process.stdout.write(
    renderLedgerFile(config.kilnDir, {
      ...(since ? { since } : {}),
      ...(flags.repo ? { repo: flags.repo } : {}),
      ...(config.dailyDollarCap !== undefined ? { dailyDollarCap: config.dailyDollarCap } : {}),
    }),
  );
}

function reviseCommand(argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const jobId = flags.positionals[0];
  if (
    !jobId ||
    flags.positionals.length !== 1 ||
    !flags.note ||
    flags.test ||
    hasIntakeFlags(flags) ||
    flags.deliver ||
    flags.base ||
    flags.stack
  ) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(reviseJob(config, jobId, flags.note));
}

function pauseCommand(argv: string[], pause: boolean): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  if (flags.positionals.length !== 0 || flags.test || hasIntakeFlags(flags) || flags.note || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const changed = pause ? pauseFactory(config.kilnDir) : resumeFactory(config.kilnDir);
  process.stdout.write(pause ? (changed ? "paused\n" : "already paused\n") : changed ? "resumed\n" : "already running\n");
}

async function postResultCommand(argv: string[]): Promise<void> {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const jobId = flags.positionals[0];
  if (!jobId || flags.positionals.length !== 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  assertJobId(jobId);
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(
    await postResultToJira(config, jobId, {
      ...(process.env.KILN_RUN_ID ? { runId: process.env.KILN_RUN_ID } : {}),
      ...(process.env.KILN_CHECKOUT ? { checkout: process.env.KILN_CHECKOUT } : {}),
    }),
  );
}

function gateCommand(choice: "approve" | "reject", argv: string[]): void {
  const flags = parseFlags(argv);
  rejectServeFlags(flags);
  const jobId = flags.positionals[0];
  if (!jobId || flags.positionals.length !== 1 || flags.test || flags.note || hasIntakeFlags(flags) || flags.deliver || flags.base || flags.stack) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  process.stdout.write(answerJob(config, jobId, choice));
}

async function serveCommand(argv: string[]): Promise<void> {
  const flags = parseFlags(argv);
  if (
    flags.positionals.length !== 0 ||
    flags.test ||
    hasIntakeFlags(flags) ||
    flags.deliver ||
    flags.base ||
    flags.stack ||
    (flags.noTick && flags.tickSeconds !== undefined)
  ) {
    usage();
  }
  const config = resolveKilnConfig({ configPath: flags.configPath });
  const port = flags.port ?? 4100;
  const tickSeconds = flags.noTick ? undefined : (flags.tickSeconds ?? 30);
  await startServe({
    config,
    port,
    ...(tickSeconds !== undefined ? { tickSeconds } : {}),
  });
}

function hasIntakeFlags(flags: FlagBag): boolean {
  return Boolean(
    flags.repo ||
      flags.spec ||
      flags.prompt ||
      flags.jira ||
      flags.title ||
      flags.issue ||
      flags.workflow ||
      flags.context ||
      flags.dryRun ||
      flags.stack ||
      flags.after.length > 0,
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (!command || command === "--help" || command === "-h" || command === "help") usage();
  if (command === "--version" || command === "-v") {
    if (argv.length !== 1) usage();
    process.stdout.write(formatVersionReport());
    return;
  }
  if (command === "repo") {
    repoCommand(argv.slice(1));
    return;
  }
  if (command === "add") {
    await addCommand(argv.slice(1));
    return;
  }
  if (command === "import") {
    importCommand(argv.slice(1));
    return;
  }
  if (command === "tick") {
    tickCommand(argv.slice(1));
    return;
  }
  if (command === "status") {
    statusCommand(argv.slice(1));
    return;
  }
  if (command === "post-result") {
    await postResultCommand(argv.slice(1));
    return;
  }
  if (command === "approve") {
    gateCommand("approve", argv.slice(1));
    return;
  }
  if (command === "reject") {
    gateCommand("reject", argv.slice(1));
    return;
  }
  if (command === "retry") {
    retryCommand(argv.slice(1));
    return;
  }
  if (command === "cancel") {
    cancelCommand(argv.slice(1));
    return;
  }
  if (command === "remove") {
    removeCommand(argv.slice(1));
    return;
  }
  if (command === "clean") {
    cleanCommand(argv.slice(1));
    return;
  }
  if (command === "next" || command === "hold" || command === "release") {
    queueActionCommand(command, argv.slice(1));
    return;
  }
  if (command === "queue") {
    queueCommand(argv.slice(1));
    return;
  }
  if (command === "revise") {
    reviseCommand(argv.slice(1));
    return;
  }
  if (command === "pause") {
    pauseCommand(argv.slice(1), true);
    return;
  }
  if (command === "resume") {
    pauseCommand(argv.slice(1), false);
    return;
  }
  if (command === "ledger") {
    ledgerCommand(argv.slice(1));
    return;
  }
  if (command === "sandbox") {
    sandboxCommand(argv.slice(1));
    return;
  }
  if (command === "serve") {
    await serveCommand(argv.slice(1));
    return;
  }
  usage();
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
