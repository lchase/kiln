import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { KilnConfigError } from "./errors.js";
import { builtinSkillsDir } from "./paths.js";
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_FIX_ROUNDS,
  DEFAULT_MAX_SAME_FINGERPRINT,
  DEFAULT_STALL_TIMEOUT_MS,
  KilnConfigFileSchema,
  REPO_NAME,
  type JiraConfig,
  type RepoEntry,
  type RouteConfig,
  type SandboxSettings,
  type TriggerConfig,
} from "./schemas.js";
import { resolveBoardTheme, type BoardThemeId } from "./theme.js";

export interface LoadedKilnConfig {
  configPath: string;
  /** Directory that holds the config file. Relative repo paths in the file resolve from here. */
  configDir: string;
  note?: string;
  /**
   * Repo name → checkout. `deliver` defaults to `local`. `base` is unset when
   * the config omits it; tick discovers origin's default branch then.
   */
  repos: Record<
    string,
    {
      path: string;
      test?: string;
      deliver: "local" | "pr";
      base?: string;
      /** Pull request title template. Applied only when the job has an issue. */
      prTitle?: string;
      /** Remote branch template. The config file key is `branch`. */
      branchTemplate?: string;
      /** Overrides `maxAttempts` for jobs in this repo. */
      maxAttempts?: number;
      /** Overrides `maxFixRounds` for jobs in this repo. */
      maxFixRounds?: number;
      /** GitHub label for `review-requests` in this checkout. Overrides the trigger label. */
      reviewLabel?: string;
      reviewBots?: string[];
      answerReviews?: boolean;
    }
  >;
  /**
   * Kiln home. Jobs, logs, deliveries, launching, launch-errors, attempts,
   * feedback, specs, and the append-only event log live here: the directory of the config file
   * (`--config`'s directory, `$KILN_HOME`, or `~/.kiln`).
   */
  kilnDir: string;
  jobsDir: string;
  /** In-flight cap for `kiln tick`. Default 2. */
  maxConcurrent: number;
  /**
   * Quiet time before a running job is killed. Default 15 minutes.
   * `<= 0` disables stall detection.
   */
  stallTimeoutMs: number;
  /** Transient failures before the job needs a person. Default 3. */
  maxAttempts: number;
  /** True: the tick leaves finished runs' worktrees in place. Default false. */
  keepWorktrees: boolean;
  /** Pull request fix rounds before needs-human. Default 2. */
  maxFixRounds: number;
  /** Identical fingerprints before Needs human. Default 3. */
  maxSameFingerprint: number;
  /**
   * Recorded dollars allowed on the local calendar day.
   * Unset means new runs are not blocked by spend.
   */
  dailyDollarCap?: number;
  /** Passed to `yak run --adapter`. Default `claude-code`. */
  adapter: "mock" | "claude-code";
  /** Review bots to act on in every repo, as written in the file. See `reviewBotsFor`. */
  reviewBots?: string[];
  /** Write on pull requests after a fix round, in every repo that does not say otherwise. Default off. */
  answerReviews?: boolean;
  /** Global sandbox settings. Every field is optional; omitted mode is off. */
  sandbox: SandboxSettings;
  /** Per-workflow sandbox overrides, keyed by workflow name. */
  workflowSandbox: Record<string, SandboxSettings>;
  /**
   * Jira Cloud credentials from the config file, with empty strings removed.
   * Environment variables override these at intake time. Absent when unset.
   */
  jira?: JiraConfig;
  /** File triggers. Built-ins are merged in when a tick evaluates them. */
  triggers: TriggerConfig[];
  /** File routes. Built-in review and pull-request routes are merged in at evaluation. */
  routes: RouteConfig[];
  /** Absolute path of the reviewer prompt, when the config sets one. */
  reviewPrompt?: string;
  /**
   * Local workflows, prompts, and skills beside the published package.
   * Missing directories are empty. `skillDirs` lists only directories that exist.
   */
  overlay: {
    workflowsDir: string;
    promptsDir: string;
    skillDirs: string[];
  };
  /** Board palette. Missing or unknown config values are `kiln`. */
  boardTheme: BoardThemeId;
}

export interface LoadKilnConfigOptions {
  /**
   * Working directory. `resolveKilnConfig` uses it for relative `--config`
   * and `KILN_HOME`. `loadKilnConfig` ignores it: the kiln home is the
   * config file's directory.
   */
  cwd?: string;
  /** Home directory used to expand `~`. */
  home?: string;
}

export interface ResolveKilnConfigOptions extends LoadKilnConfigOptions {
  /** Explicit config file. Relative paths are resolved from `cwd`. */
  configPath?: string;
}

const CONFIG_NAME = "kiln.config.json";

/** Whether Kiln writes on this repo's pull requests: the repo's setting, else the top-level one, else off. */
export function answersReviews(config: Pick<LoadedKilnConfig, "answerReviews" | "repos">, repoName: string): boolean {
  return config.repos[repoName]?.answerReviews ?? config.answerReviews ?? false;
}

/** The review bots to act on in a repo: the top-level list plus the repo's own, each once. */
export function reviewBotsFor(config: Pick<LoadedKilnConfig, "reviewBots" | "repos">, repoName: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const bot of [...(config.reviewBots ?? []), ...(config.repos[repoName]?.reviewBots ?? [])]) {
    const key = bot.trim().toLowerCase().replace(/\[bot\]$/, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(bot.trim());
  }
  return out;
}

export function loadKilnConfig(configPath: string, options: LoadKilnConfigOptions = {}): LoadedKilnConfig {
  const home = options.home ?? homedir();
  const resolvedPath = resolve(configPath);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolvedPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new KilnConfigError(`Could not read kiln config ${resolvedPath}: ${message}`);
  }
  const parsed = KilnConfigFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new KilnConfigError(`Kiln config ${resolvedPath} is invalid: ${parsed.error.message}`);
  }

  const configDir = dirname(resolvedPath);
  const repos: LoadedKilnConfig["repos"] = {};
  for (const [name, entry] of Object.entries(parsed.data.repos)) {
    assertRepoName(name);
    const checkout = assertCheckoutDirectory(name, configDir, entry.path, home);
    repos[name] = {
      path: checkout,
      ...(entry.test ? { test: entry.test } : {}),
      deliver: entry.deliver ?? "local",
      ...(entry.base ? { base: entry.base } : {}),
      ...(entry.prTitle ? { prTitle: entry.prTitle } : {}),
      ...(entry.branch ? { branchTemplate: entry.branch } : {}),
      ...(entry.maxAttempts !== undefined ? { maxAttempts: entry.maxAttempts } : {}),
      ...(entry.maxFixRounds !== undefined ? { maxFixRounds: entry.maxFixRounds } : {}),
      ...(entry.reviewLabel ? { reviewLabel: entry.reviewLabel } : {}),
      ...(entry.reviewBots && entry.reviewBots.length > 0 ? { reviewBots: entry.reviewBots } : {}),
      ...(entry.answerReviews !== undefined ? { answerReviews: entry.answerReviews } : {}),
    };
  }

  const kilnDir = configDir;
  const jira = jiraFromFile(parsed.data.jira);
  return {
    configPath: resolvedPath,
    configDir,
    note: parsed.data.note,
    repos,
    kilnDir,
    jobsDir: join(kilnDir, "jobs"),
    maxConcurrent: parsed.data.maxConcurrent ?? 2,
    stallTimeoutMs: parsed.data.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
    maxAttempts: parsed.data.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    keepWorktrees: parsed.data.keepWorktrees ?? false,
    maxFixRounds: parsed.data.maxFixRounds ?? DEFAULT_MAX_FIX_ROUNDS,
    maxSameFingerprint: parsed.data.maxSameFingerprint ?? DEFAULT_MAX_SAME_FINGERPRINT,
    ...(parsed.data.dailyDollarCap !== undefined ? { dailyDollarCap: parsed.data.dailyDollarCap } : {}),
    adapter: parsed.data.adapter ?? "claude-code",
    ...(parsed.data.reviewBots && parsed.data.reviewBots.length > 0 ? { reviewBots: parsed.data.reviewBots } : {}),
    ...(parsed.data.answerReviews !== undefined ? { answerReviews: parsed.data.answerReviews } : {}),
    sandbox: parsed.data.sandbox ?? {},
    workflowSandbox: workflowSandboxFrom(parsed.data.workflows),
    ...(jira ? { jira } : {}),
    triggers: parsed.data.triggers ?? [],
    routes: parsed.data.routes ?? [],
    ...(parsed.data.reviewPrompt
      ? { reviewPrompt: resolveConfiguredPath(configDir, parsed.data.reviewPrompt, home) }
      : {}),
    overlay: overlayFrom(configDir, home, parsed.data.overlay),
    boardTheme: resolveBoardTheme(parsed.data.board?.theme),
  };
}

/**
 * One kiln home: `--config <file>` if given, else `$KILN_HOME/kiln.config.json`
 * when `KILN_HOME` is set, else `~/.kiln/kiln.config.json`.
 */
export function resolveKilnConfig(options: ResolveKilnConfigOptions = {}): LoadedKilnConfig {
  const cwd = options.cwd ?? process.cwd();
  const home = options.home ?? homedir();
  if (options.configPath) {
    return loadKilnConfig(resolve(cwd, options.configPath), { cwd, home });
  }

  const configPath = defaultConfigPath(options);
  assertNoStaleCwdConfig(cwd, configPath);
  if (!existsSync(configPath)) {
    throw new KilnConfigError(
      [
        "No kiln config found.",
        `Run kiln repo add <name> <path> from any directory to create ${configPath}.`,
        "Set KILN_HOME or pass --config <file> to use a different kiln home.",
        "Do not commit checkout paths.",
      ].join("\n"),
    );
  }
  return loadKilnConfig(configPath, { cwd, home });
}

export interface AddRepoOptions extends ResolveKilnConfigOptions {
  name: string;
  /** Path as the user typed it. A relative path is stored absolute, resolved from `cwd`. */
  repoPath: string;
  test?: string;
  /** `local` (default) or `pr`. Omitted on update keeps the stored value. */
  deliver?: "local" | "pr";
  /** Pull request base branch. Omitted on update keeps the stored value. */
  base?: string;
}

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** Create or update one repo entry. Returns the text to print. */
export function addRepo(options: AddRepoOptions): string {
  const cwd = options.cwd ?? process.cwd();
  const home = options.home ?? homedir();
  assertRepoName(options.name);
  if (options.test !== undefined && !options.test.trim()) {
    throw new KilnConfigError("The test command is empty. Omit --test, or pass a command.");
  }
  if (options.base !== undefined) assertBranchName(options.base);

  const configPath = configPathForWrite(options);
  const configDir = dirname(configPath);
  const storedPath = pathToStore(options.repoPath, cwd, home);
  const checkout = resolveConfiguredPath(configDir, storedPath, home);
  if (!existsSync(checkout) || !statSync(checkout).isDirectory()) {
    throw new KilnConfigError(`Checkout for ${options.name} does not exist or is not a directory: ${checkout}.`);
  }

  const raw = readConfigObject(configPath);
  const repos = repoMap(raw);
  const previous = repos[options.name];
  const entry: RepoEntry = { path: storedPath };
  const previousTest = previousString(previous, "test");
  const test = options.test ?? previousTest;
  if (test) entry.test = test;
  const deliver = options.deliver ?? previousDeliver(previous);
  if (deliver) entry.deliver = deliver;
  const base = options.base ?? previousString(previous, "base");
  if (base) entry.base = base;
  const prTitle = previousString(previous, "prTitle");
  if (prTitle) entry.prTitle = prTitle;
  const branchTemplate = previousString(previous, "branch");
  if (branchTemplate) entry.branch = branchTemplate;
  const maxAttempts = previousNumber(previous, "maxAttempts");
  if (maxAttempts !== undefined) entry.maxAttempts = maxAttempts;
  const maxFixRounds = previousNumber(previous, "maxFixRounds");
  if (maxFixRounds !== undefined) entry.maxFixRounds = maxFixRounds;
  repos[options.name] = entry;
  raw.repos = repos;

  const parsed = KilnConfigFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new KilnConfigError(`Kiln config ${configPath} is invalid: ${parsed.error.message}`);
  }

  mkdirSync(configDir, { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(raw, null, 2)}\n`);
  const effectiveDeliver = options.deliver ?? previousDeliver(previous) ?? "local";
  const lines = [`added ${options.name}`, `path ${checkout}`];
  if (entry.test) lines.push(`test ${entry.test}`);
  lines.push(`deliver ${effectiveDeliver}`);
  if (entry.base) lines.push(`base ${entry.base}`);
  if (entry.prTitle) lines.push(`prTitle ${entry.prTitle}`);
  if (entry.branch) lines.push(`branch ${entry.branch}`);
  const change =
    effectiveDeliver === "pr"
      ? `kiln repo add ${options.name} ${options.repoPath} --deliver local`
      : `kiln repo add ${options.name} ${options.repoPath} --deliver pr --base main`;
  lines.push(`Change delivery with: ${change}`);
  lines.push(`wrote ${configPath}`);
  return `${lines.join("\n")}\n`;
}

/** Attempt cap for one repo: the repo override, otherwise the global cap. */
export function attemptsFor(config: LoadedKilnConfig, repo: string): number {
  return config.repos[repo]?.maxAttempts ?? config.maxAttempts;
}

/** Fix-round cap for one repo: the repo override, otherwise the global cap. */
export function fixRoundsFor(config: LoadedKilnConfig, repo: string): number {
  return config.repos[repo]?.maxFixRounds ?? config.maxFixRounds;
}

export function renderRepoList(config: LoadedKilnConfig): string {
  const names = Object.keys(config.repos).sort();
  if (names.length === 0) return "no repos\n";
  const lines = names.map((name) => {
    const repo = config.repos[name];
    if (!repo) return name;
    const bits = [name, repo.path];
    if (repo.test) bits.push(`test ${repo.test}`);
    bits.push(`deliver ${repo.deliver}`);
    if (repo.base) bits.push(`base ${repo.base}`);
    if (repo.prTitle) bits.push(`prTitle ${repo.prTitle}`);
    if (repo.branchTemplate) bits.push(`branch ${repo.branchTemplate}`);
    return bits.join("  ");
  });
  return `${lines.join("\n")}\n`;
}

export function assertBranchName(name: string): void {
  if (!BRANCH_NAME.test(name) || name.includes("..") || name.endsWith("/") || name.includes("//")) {
    throw new KilnConfigError(
      `--base ${JSON.stringify(name)} must be a branch name (letters, digits, dots, underscores, hyphens, and slashes).`,
    );
  }
}

export function assertRepoName(name: string): void {
  if (!REPO_NAME.test(name)) {
    throw new KilnConfigError(
      `Repo name ${JSON.stringify(name)} must start with a letter or digit and contain only letters, digits, dots, underscores, and hyphens.`,
    );
  }
}

function defaultConfigPath(options: ResolveKilnConfigOptions): string {
  return join(kilnHomeDirectory(options), CONFIG_NAME);
}

/** `$KILN_HOME` when set, otherwise `~/.kiln`. A relative `KILN_HOME` resolves from `cwd`. */
function kilnHomeDirectory(options: ResolveKilnConfigOptions): string {
  const cwd = options.cwd ?? process.cwd();
  const fromEnv = process.env.KILN_HOME;
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) return resolve(cwd, fromEnv);
  const home = options.home ?? homedir();
  return join(home, ".kiln");
}

function configPathForWrite(options: ResolveKilnConfigOptions): string {
  const cwd = options.cwd ?? process.cwd();
  if (options.configPath) return resolve(cwd, options.configPath);
  const configPath = defaultConfigPath(options);
  assertNoStaleCwdConfig(cwd, configPath);
  return configPath;
}

/**
 * A leftover `./.kiln/kiln.config.json` used to be a second kiln home.
 * Fail instead of ignoring it when the machine home has no config yet.
 */
function assertNoStaleCwdConfig(cwd: string, homeConfig: string): void {
  const cwdConfig = join(cwd, ".kiln", CONFIG_NAME);
  if (!existsSync(cwdConfig)) return;
  if (resolve(cwdConfig) === resolve(homeConfig)) return;
  if (existsSync(homeConfig)) return;
  throw new KilnConfigError(
    `Found ${cwdConfig} but no home config at ${homeConfig}. mv ./.kiln ~/.kiln or pass --config / set KILN_HOME.`,
  );
}

function readConfigObject(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) return { repos: {}, board: { theme: "dark" } };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new KilnConfigError(`Could not read kiln config ${configPath}: ${message}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new KilnConfigError(`Kiln config ${configPath} must be a JSON object.`);
  }
  return raw as Record<string, unknown>;
}

function previousString(previous: unknown, key: string): string | undefined {
  if (typeof previous !== "object" || previous === null || !(key in previous)) return undefined;
  const value = (previous as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function previousNumber(previous: unknown, key: string): number | undefined {
  if (typeof previous !== "object" || previous === null || !(key in previous)) return undefined;
  const value = (previous as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function previousDeliver(previous: unknown): "local" | "pr" | undefined {
  const value = previousString(previous, "deliver");
  if (value === "local" || value === "pr") return value;
  return undefined;
}

function repoMap(raw: Record<string, unknown>): Record<string, unknown> {
  const repos = raw.repos;
  if (repos === undefined) return {};
  if (typeof repos !== "object" || repos === null || Array.isArray(repos)) {
    throw new KilnConfigError("Kiln config repos must be an object.");
  }
  return repos as Record<string, unknown>;
}

export function resolveConfiguredPath(configDir: string, value: string, home: string): string {
  const expanded = expandHome(value, home);
  return isAbsolute(expanded) ? expanded : resolve(configDir, expanded);
}

/** Resolved checkout. The loader and the settings API both refuse a missing directory. */
export function assertCheckoutDirectory(name: string, configDir: string, value: string, home: string): string {
  const checkout = resolveConfiguredPath(configDir, value, home);
  if (!existsSync(checkout) || !statSync(checkout).isDirectory()) {
    throw new KilnConfigError(
      `Checkout for ${name} does not exist or is not a directory: ${checkout}. Set repos.${name}.path in the kiln config.`,
    );
  }
  return checkout;
}

function pathToStore(userPath: string, cwd: string, home: string): string {
  if (userPath === "~" || userPath.startsWith("~/")) return userPath;
  if (isAbsolute(userPath)) return userPath;
  return resolve(cwd, userPath);
}

function overlayFrom(
  configDir: string,
  home: string,
  overlay: OverlayPaths | undefined,
): LoadedKilnConfig["overlay"] {
  const workflowsDir = optionalDirectory(
    overlay?.workflows ? resolveConfiguredPath(configDir, overlay.workflows, home) : join(configDir, "workflows"),
    "overlay.workflows",
  );
  const promptsDir = optionalDirectory(
    overlay?.prompts ? resolveConfiguredPath(configDir, overlay.prompts, home) : join(configDir, "prompts"),
    "overlay.prompts",
  );
  const report = overlaySkillReport(configDir, home, overlay);
  const [root, ...extras] = report.folders;
  if (root) optionalDirectory(root.resolved, "overlay.skills");
  extras.forEach((folder, index) => optionalDirectory(folder.resolved, `overlay.skillPaths.${index}`));
  return { workflowsDir, promptsDir, skillDirs: report.skillDirs };
}

export interface OverlayPaths {
  workflows?: string;
  prompts?: string;
  skills?: string;
  skillPaths?: string[];
}

/** One skill folder as the operator typed it, and what is in it. A path that is a file does not exist. */
export interface SkillFolderReport {
  /** The stored value, `~` kept. The skills folder is the default path when the setting is blank. */
  typed: string;
  resolved: string;
  exists: boolean;
  /** `<name>` of each `<name>/SKILL.md` directly in the folder, sorted. */
  skills: string[];
}

export interface OverlaySkillReport {
  /** What agents get. {@link loadKilnConfig} uses this same list. */
  skillDirs: string[];
  /** The skills folder, then every `skillPaths` entry in order. */
  folders: SkillFolderReport[];
  /** Sorted, de-duplicated skill names under `skillDirs`. */
  skills: string[];
  /** Sorted names of the skills shipped with Kiln. A step gets them only when its `skills` list names them. */
  builtin: string[];
}

/** The skill folders agents get and the skill names in them. Reads the disk, never throws for a bad path. */
export function overlaySkillReport(configDir: string, home: string, overlay: OverlayPaths | undefined): OverlaySkillReport {
  const root = overlay?.skills
    ? { typed: overlay.skills, resolved: resolveConfiguredPath(configDir, overlay.skills, home) }
    : { typed: join(configDir, "skills"), resolved: join(configDir, "skills") };
  const entries = [
    root,
    ...(overlay?.skillPaths ?? []).map((typed) => ({ typed, resolved: resolveConfiguredPath(configDir, typed, home) })),
  ];
  const folders = entries.map(({ typed, resolved }) => {
    const exists = isDirectory(resolved);
    return { typed, resolved, exists, skills: exists ? skillNames(resolved) : [] };
  });
  const skillDirs = existingSkillDirs(folders.map((folder) => folder.resolved));
  const names = new Set<string>();
  for (const folder of folders) {
    if (skillDirs.includes(folder.resolved)) for (const name of folder.skills) names.add(name);
  }
  const shipped = builtinSkillsDir();
  return {
    skillDirs,
    folders,
    skills: [...names].sort((left, right) => left.localeCompare(right)),
    builtin: shipped ? skillNames(shipped) : [],
  };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function skillNames(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((name) => isFile(join(dir, name, "SKILL.md"))).sort((left, right) => left.localeCompare(right));
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A missing path is empty. A path that exists and is not a directory is a config error. */
function optionalDirectory(resolved: string, label: string): string {
  if (existsSync(resolved) && !statSync(resolved).isDirectory()) {
    throw new KilnConfigError(`${label} must be a directory: ${resolved}.`);
  }
  return resolved;
}

function existingSkillDirs(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of paths) {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    let key = dir;
    try {
      key = realpathSync(dir);
    } catch {
      key = dir;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out;
}

function workflowSandboxFrom(
  workflows: Record<string, { sandbox?: SandboxSettings }> | undefined,
): Record<string, SandboxSettings> {
  if (!workflows) return {};
  const out: Record<string, SandboxSettings> = {};
  for (const [name, entry] of Object.entries(workflows)) {
    if (entry.sandbox) out[name] = entry.sandbox;
  }
  return out;
}

function jiraFromFile(jira: JiraConfig | undefined): JiraConfig | undefined {
  if (!jira) return undefined;
  const baseUrl = jira.baseUrl?.trim();
  const email = jira.email?.trim();
  const apiToken = jira.apiToken?.trim();
  const acceptanceField = jira.acceptanceField?.trim();
  if (!baseUrl && !email && !apiToken && !acceptanceField) return undefined;
  return {
    ...(baseUrl ? { baseUrl } : {}),
    ...(email ? { email } : {}),
    ...(apiToken ? { apiToken } : {}),
    ...(acceptanceField ? { acceptanceField } : {}),
  };
}

function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/")) return join(home, value.slice(2));
  return value;
}
