// Pure helpers for the Settings page: no DOM and no imports, so node tests can load this file.

export interface RepoEntry {
  path: string;
  test?: string;
  deliver?: "pr" | "local";
  base?: string;
  prTitle?: string;
  branch?: string;
  maxAttempts?: number;
  maxFixRounds?: number;
}

export interface TriggerEntry {
  id: string;
  kind: "schedule" | "jira" | "pr";
  enabled: boolean;
  builtin?: boolean;
  cron?: string;
  every?: string;
  repo?: string;
  jql?: string;
  label?: string;
  status?: string;
  maxNew?: number;
  maxQueued?: number;
}

export interface RouteEntry {
  id: string;
  trigger: string;
  action: "create" | "attach";
  workflow?: string;
  repo?: string;
  builtin?: boolean;
}

export interface SkillCheck {
  folders: { typed: string; exists: boolean; skills: string[] }[];
  skills: string[];
  builtin: string[];
}

export interface SettingsDoc {
  path: string;
  revision: string;
  repos: Record<string, RepoEntry>;
  stallTimeoutMs?: number;
  maxAttempts?: number;
  keepWorktrees?: boolean;
  maxFixRounds?: number;
  maxSameFingerprint?: number;
  dailyDollarCap?: number;
  maxConcurrent?: number;
  adapter?: "mock" | "claude-code";
  sandbox?: { mode?: "off" | "docker" | "microvm"; allowDomains?: string[] };
  triggers: TriggerEntry[];
  routes: RouteEntry[];
  jira: { baseUrl?: string; email?: string; acceptanceField?: string; token: string };
  overlay?: { workflows?: string; prompts?: string; skills?: string; skillPaths?: string[] };
  skillCheck?: SkillCheck;
  spentToday?: number;
  sandboxCheck?: { on: boolean; problem?: string };
  board: { theme: string };
  defaults: {
    prTitle: string;
    branch: string;
    maxAttempts: number;
    stallTimeoutMs: number;
    maxFixRounds: number;
    maxSameFingerprint: number;
    maxConcurrent: number;
    sandboxDomains: string[];
  };
  file: Record<string, unknown>;
}

/** What the Limits, Sandbox and Edit the file sections show. Numbers stay text so a typo reaches the server's check. */
export interface Draft {
  maxConcurrent: string;
  dailyDollarCap: string;
  stallTimeout: string;
  maxAttempts: string;
  maxSameFingerprint: string;
  maxFixRounds: string;
  adapter: "claude-code" | "mock";
  keepWorktrees: boolean;
  sandboxOn: boolean;
  domains: string;
  file: string;
  repos: RepoRow[];
  triggers: TriggerRow[];
  routes: RouteRow[];
  jiraBase: string;
  jiraEmail: string;
  jiraAcceptance: string;
  overlayWorkflows: string;
  overlayPrompts: string;
  overlaySkills: string;
  overlayPaths: string;
}

/** Rows keep every field as text, as typed. */
export interface RepoRow {
  name: string;
  path: string;
  test: string;
  deliver: "pr" | "local";
  base: string;
  prTitle: string;
  branch: string;
  maxAttempts: string;
  maxFixRounds: string;
}

export interface TriggerRow {
  id: string;
  kind: "schedule" | "jira" | "pr";
  enabled: boolean;
  builtin: boolean;
  cron: string;
  label: string;
  maxNew: string;
  maxQueued: string;
  every: string;
  jql: string;
  status: string;
  repo: string;
}

export interface RouteRow {
  id: string;
  trigger: string;
  action: "create" | "attach";
  workflow: string;
  repo: string;
  builtin: boolean;
}

export const blankRepo = (): RepoRow => ({ name: "", path: "", test: "", deliver: "local", base: "", prTitle: "", branch: "", maxAttempts: "", maxFixRounds: "" });
export const blankTrigger = (): TriggerRow => ({ id: "", kind: "schedule", enabled: true, builtin: false, cron: "", label: "", maxNew: "", maxQueued: "", every: "", jql: "", status: "", repo: "" });
export const blankRoute = (): RouteRow => ({ id: "", trigger: "", action: "create", workflow: "", repo: "", builtin: false });

export interface Change {
  section: string;
  field: string;
}

/** The stall timeout is stored in milliseconds and edited in minutes: a whole number shows as an integer, else one decimal. */
export function minutesText(ms: number): string {
  const minutes = ms / 60000;
  return minutes === Math.floor(minutes) ? String(minutes) : minutes.toFixed(1);
}

const text = (value: number | undefined): string => (value === undefined || value === null ? "" : String(value));

export function draftOf(doc: SettingsDoc): Draft {
  return {
    maxConcurrent: text(doc.maxConcurrent),
    dailyDollarCap: text(doc.dailyDollarCap),
    stallTimeout: doc.stallTimeoutMs === undefined ? "" : minutesText(doc.stallTimeoutMs),
    maxAttempts: text(doc.maxAttempts),
    maxSameFingerprint: text(doc.maxSameFingerprint),
    maxFixRounds: text(doc.maxFixRounds),
    adapter: doc.adapter === "mock" ? "mock" : "claude-code",
    keepWorktrees: doc.keepWorktrees === true,
    sandboxOn: (doc.sandbox?.mode ?? "off") !== "off",
    domains: (doc.sandbox?.allowDomains ?? []).join("\n"),
    file: JSON.stringify(doc.file, null, 2),
    repos: Object.keys(doc.repos)
      .sort()
      .map((name) => {
        const repo = doc.repos[name] as RepoEntry;
        return {
          name,
          path: repo.path ?? "",
          test: repo.test ?? "",
          deliver: repo.deliver === "pr" ? "pr" : "local",
          base: repo.base ?? "",
          prTitle: repo.prTitle ?? "",
          branch: repo.branch ?? "",
          maxAttempts: text(repo.maxAttempts),
          maxFixRounds: text(repo.maxFixRounds),
        };
      }),
    triggers: doc.triggers.map((trigger) => ({
      id: trigger.id,
      kind: trigger.kind,
      enabled: trigger.enabled !== false,
      builtin: Boolean(trigger.builtin),
      cron: trigger.cron ?? "",
      label: trigger.label ?? "",
      maxNew: text(trigger.maxNew),
      maxQueued: text(trigger.maxQueued),
      every: trigger.every ?? "",
      jql: trigger.jql ?? "",
      status: trigger.status ?? "",
      repo: trigger.repo ?? "",
    })),
    routes: doc.routes.map((route) => ({
      id: route.id,
      trigger: route.trigger,
      action: route.action === "attach" ? "attach" : "create",
      workflow: route.workflow ?? "",
      repo: route.repo ?? "",
      builtin: Boolean(route.builtin),
    })),
    jiraBase: doc.jira.baseUrl ?? "",
    jiraEmail: doc.jira.email ?? "",
    jiraAcceptance: doc.jira.acceptanceField ?? "",
    overlayWorkflows: doc.overlay?.workflows ?? "",
    overlayPrompts: doc.overlay?.prompts ?? "",
    overlaySkills: doc.overlay?.skills ?? "",
    overlayPaths: (doc.overlay?.skillPaths ?? []).join("\n"),
  };
}

/** Blank is unset. Text that is not a number goes to the server as typed, which answers with the field's error. */
export function optionalInt(raw: string): number | string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  return /^-?\d+$/.test(value) ? Number(value) : value;
}

export function optionalNumber(raw: string): number | string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  return /^\d+(\.\d+)?$/.test(value) ? Number(value) : value;
}

export function domainList(raw: string): string[] {
  return raw.split(/[\s,]+/).map((part) => part.trim()).filter(Boolean);
}

/** Unedited text saves the loaded milliseconds, so a value that is not whole minutes is not rounded by a save. */
export function stallPayload(raw: string, loadedMs: number | undefined): number | string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (loadedMs !== undefined && value === minutesText(loadedMs)) return loadedMs;
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  return Math.round(Number(value) * 60000);
}

/** `deliver` is written when it is a pull request or the file already had one, so an untouched repo is not rewritten. */
function repoPayload(row: RepoRow, was?: RepoEntry): Record<string, unknown> {
  const entry: Record<string, unknown> = { path: row.path };
  if (row.test) entry.test = row.test;
  if (row.deliver === "pr" || was?.deliver) entry.deliver = row.deliver;
  if (row.base) entry.base = row.base;
  if (row.prTitle) entry.prTitle = row.prTitle;
  if (row.branch) entry.branch = row.branch;
  const attempts = optionalInt(row.maxAttempts);
  const rounds = optionalInt(row.maxFixRounds);
  if (attempts !== undefined) entry.maxAttempts = attempts;
  if (rounds !== undefined) entry.maxFixRounds = rounds;
  return entry;
}

function triggerPayload(row: TriggerRow): Record<string, unknown> {
  const entry: Record<string, unknown> = { id: row.id, kind: row.kind };
  if (!row.enabled) entry.enabled = false;
  // Only the fields of the row's own kind: a switch of kind must not carry the old kind's values.
  const keys = row.kind === "schedule" ? ["cron", "label"] : row.kind === "jira" ? ["every", "jql", "label", "status", "repo"] : [];
  for (const key of keys) {
    const value = row[key as keyof TriggerRow];
    if (typeof value === "string" && value.trim()) entry[key] = value.trim();
  }
  if (row.kind === "schedule") {
    const maxNew = optionalInt(row.maxNew);
    const maxQueued = optionalInt(row.maxQueued);
    if (maxNew !== undefined) entry.maxNew = maxNew;
    if (maxQueued !== undefined) entry.maxQueued = maxQueued;
  }
  return entry;
}

function routePayload(row: RouteRow): Record<string, unknown> {
  const entry: Record<string, unknown> = { id: row.id, trigger: row.trigger, action: row.action };
  if (row.workflow) entry.workflow = row.workflow;
  if (row.repo) entry.repo = row.repo;
  return entry;
}

/**
 * The PUT body for the form sections. A key left out of the body is cleared on the server for the limits, so every
 * limit is sent. Repos, triggers, routes, Jira and the overlay go back as drafted.
 */
export function formBody(doc: SettingsDoc, draft: Draft): Record<string, unknown> {
  const repos: Record<string, unknown> = {};
  for (const row of draft.repos) repos[row.name] = repoPayload(row, doc.repos[row.name]);
  const body: Record<string, unknown> = { revision: doc.revision, repos };
  const set = (key: string, value: unknown) => {
    if (value !== undefined) body[key] = value;
  };
  set("maxAttempts", optionalInt(draft.maxAttempts));
  set("stallTimeoutMs", stallPayload(draft.stallTimeout, doc.stallTimeoutMs));
  set("maxFixRounds", optionalInt(draft.maxFixRounds));
  if (draft.keepWorktrees) body.keepWorktrees = true;
  set("maxSameFingerprint", optionalInt(draft.maxSameFingerprint));
  set("dailyDollarCap", optionalNumber(draft.dailyDollarCap));
  const loaded = doc.sandbox?.mode ?? "off";
  const mode = draft.sandboxOn ? (loaded !== "off" ? loaded : "docker") : "off";
  const domains = domainList(draft.domains);
  body.sandbox = domains.length ? { mode, allowDomains: domains } : { mode };
  const concurrent = optionalInt(draft.maxConcurrent);
  body.maxConcurrent = concurrent === undefined ? null : concurrent;
  if (draft.adapter === "mock" || doc.adapter) body.adapter = draft.adapter;
  body.triggers = draft.triggers.map(triggerPayload);
  body.routes = draft.routes.map(routePayload);
  body.jira = { baseUrl: draft.jiraBase.trim(), email: draft.jiraEmail.trim(), acceptanceField: draft.jiraAcceptance.trim() };
  body.overlay = {
    workflows: draft.overlayWorkflows.trim(),
    prompts: draft.overlayPrompts.trim(),
    skills: draft.overlaySkills.trim(),
    skillPaths: draft.overlayPaths.split(/\n/).map((line) => line.trim()).filter(Boolean),
  };
  return body;
}

/** The body that saves only the theme: the form as last saved, plus the new theme. */
export function themeBody(doc: SettingsDoc, theme: string): Record<string, unknown> {
  return { ...formBody(doc, draftOf(doc)), board: { theme } };
}

type Scalar = "maxConcurrent" | "dailyDollarCap" | "stallTimeout" | "maxAttempts" | "maxSameFingerprint" | "maxFixRounds" | "adapter" | "keepWorktrees" | "sandboxOn" | "domains" | "jiraBase" | "jiraEmail" | "jiraAcceptance" | "overlayWorkflows" | "overlayPrompts" | "overlaySkills" | "overlayPaths" | "file";
const SCALARS: Record<string, [Scalar, string][]> = {
  "Limits and retries": [
    ["maxConcurrent", "Jobs at once"],
    ["dailyDollarCap", "Daily spending cap"],
    ["stallTimeout", "Stop a silent run after"],
    ["maxAttempts", "Attempts per job"],
    ["maxSameFingerprint", "Stop after the same failure"],
    ["maxFixRounds", "Fix rounds on a pull request"],
    ["adapter", "Agent"],
    ["keepWorktrees", "Keep finished worktrees"],
  ],
  Sandbox: [
    ["sandboxOn", "Run agents in Docker"],
    ["domains", "Sites agents may reach"],
  ],
  Jira: [
    ["jiraBase", "Base URL"],
    ["jiraEmail", "Email"],
    ["jiraAcceptance", "Acceptance field"],
  ],
  "Local workflows and skills": [
    ["overlayWorkflows", "Local workflows"],
    ["overlayPrompts", "Prompt overrides"],
    ["overlaySkills", "Skills folder"],
    ["overlayPaths", "More skill folders"],
  ],
  "Edit the file": [["file", "kiln.config.json"]],
};

const REPO_FIELDS: [keyof RepoRow, string][] = [
  ["path", "path"],
  ["test", "test command"],
  ["deliver", "deliver"],
  ["base", "base branch"],
  ["prTitle", "PR title template"],
  ["branch", "branch template"],
  ["maxAttempts", "max attempts"],
  ["maxFixRounds", "max fix rounds"],
];

function rowChanges(section: string, noun: string, saved: Record<string, unknown>[], draft: Record<string, unknown>[], out: Change[]): void {
  const was = new Map(saved.map((row) => [String(row.id), row]));
  const now = new Map(draft.map((row) => [String(row.id), row]));
  for (const [id, row] of was) {
    if (!now.has(id)) out.push({ section, field: `${noun} ${id} removed` });
    else if (JSON.stringify(row) !== JSON.stringify(now.get(id))) out.push({ section, field: `${noun} ${id} changed` });
  }
  for (const id of now.keys()) if (!was.has(id)) out.push({ section, field: `${noun} ${id} added` });
}

/** Each field whose draft differs from the saved one, in nav order. */
export function changesOf(saved: Draft, draft: Draft): Change[] {
  const out: Change[] = [];
  const scalars = (section: string) => {
    for (const [key, field] of SCALARS[section] ?? []) if (saved[key] !== draft[key]) out.push({ section, field });
  };
  const was = new Map(saved.repos.map((row) => [row.name, row]));
  const now = new Map(draft.repos.map((row) => [row.name, row]));
  for (const [name, row] of [...was].sort(([a], [b]) => a.localeCompare(b))) {
    const next = now.get(name);
    if (!next) out.push({ section: "Repos", field: `${name} removed` });
    else for (const [key, label] of REPO_FIELDS) if (row[key] !== next[key]) out.push({ section: "Repos", field: `${name} ${label}` });
  }
  for (const name of [...now.keys()].sort()) if (!was.has(name)) out.push({ section: "Repos", field: `${name} added` });
  scalars("Limits and retries");
  scalars("Sandbox");
  rowChanges("Triggers", "trigger", saved.triggers.map(triggerPayload), draft.triggers.map(triggerPayload), out);
  rowChanges("Triggers", "route", saved.routes.map(routePayload), draft.routes.map(routePayload), out);
  scalars("Jira");
  scalars("Local workflows and skills");
  scalars("Edit the file");
  return out;
}

/** "in Limits and retries: Jobs at once, Agent; in Sandbox: Sites agents may reach" */
export function summary(changes: readonly Change[]): string {
  const groups = new Map<string, string[]>();
  for (const change of changes) groups.set(change.section, [...(groups.get(change.section) ?? []), change.field]);
  return [...groups].map(([section, fields]) => `in ${section}: ${fields.join(", ")}`).join("; ");
}

/** Same ids and titles as SETTINGS_SECTIONS in view-helpers.ts. */
export const SECTIONS = [
  { id: "repos", title: "Repos" },
  { id: "limits", title: "Limits and retries" },
  { id: "sandbox", title: "Sandbox" },
  { id: "triggers", title: "Triggers" },
  { id: "jira", title: "Jira" },
  { id: "workflows", title: "Local workflows and skills" },
  { id: "appearance", title: "Appearance" },
  { id: "file", title: "Edit the file" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];


export const THEMES: readonly { id: string; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "gruvbox", label: "Gruvbox" },
];

/** A row being edited: `index` is its place in the list, or null for a row not added yet. */
export interface Editing<T> {
  index: number | null;
  row: T;
}

/** The rows with an open editor's values in place, unchecked. A new row with no key yet is left out. */
export function withEditor<T>(rows: readonly T[], editing: Editing<T> | undefined, key: (row: T) => string): T[] {
  const out = [...rows];
  if (!editing) return out;
  if (editing.index !== null) out[editing.index] = editing.row;
  else if (key(editing.row)) out.push(editing.row);
  return out;
}

export type Commit<T> = { ok: true; rows: T[]; index: number } | { ok: false; error: string };

/** Checks an open editor and puts its row in the list. `key` is the name or id the list is keyed by. */
export function commitRow<T>(rows: readonly T[], editing: Editing<T>, key: (row: T) => string, noun: string, extra?: (row: T) => string | undefined): Commit<T> {
  const id = key(editing.row);
  const label = noun === "repo" ? "Name" : "Id";
  if (!id) return { ok: false, error: `${label} is required.` };
  const problem = extra?.(editing.row);
  if (problem) return { ok: false, error: problem };
  if (rows.some((row, index) => index !== editing.index && key(row) === id)) {
    return { ok: false, error: noun === "repo" ? `A repo named ${id} is already in the list.` : `A ${noun} named ${id} is already in the list.` };
  }
  const next = [...rows];
  if (editing.index === null) next.push(editing.row);
  else next[editing.index] = editing.row;
  return { ok: true, rows: next, index: editing.index ?? next.length - 1 };
}

export type RowKind = "repo" | "trigger" | "route";

/** Open editors, one per list. Each holds the row as typed, not yet checked. */
export interface Editors {
  repo?: Editing<RepoRow>;
  trigger?: Editing<TriggerRow>;
  route?: Editing<RouteRow>;
}

export const KEY_OF = {
  repo: (row: RepoRow) => row.name,
  trigger: (row: TriggerRow) => row.id,
  route: (row: RouteRow) => row.id,
};

/** The draft with every open editor's values in place, unchecked. What the unsaved bar and the save body read. */
export function withEditors(draft: Draft, editors: Editors): Draft {
  return {
    ...draft,
    repos: withEditor(draft.repos, editors.repo, KEY_OF.repo),
    triggers: withEditor(draft.triggers, editors.trigger, KEY_OF.trigger),
    routes: withEditor(draft.routes, editors.route, KEY_OF.route),
  };
}

const routeProblem = (row: RouteRow) => (row.trigger ? undefined : "Trigger is required.");

/** Checks one open editor and commits its row. The editor stays open, now pointing at the committed row. */
export function flushEditor(draft: Draft, editors: Editors, kind: RowKind): { draft: Draft; editors: Editors; error?: string } {
  const editing = editors[kind];
  if (!editing) return { draft, editors };
  const done = <T,>(result: Commit<T>, set: (rows: T[]) => Draft, keep: (index: number) => Editors) =>
    result.ok ? { draft: set(result.rows), editors: keep(result.index) } : { draft, editors, error: result.error };
  if (kind === "repo") {
    const e = editors.repo as Editing<RepoRow>;
    return done(commitRow(draft.repos, e, KEY_OF.repo, "repo"), (repos) => ({ ...draft, repos }), (index) => ({ ...editors, repo: { index, row: e.row } }));
  }
  if (kind === "trigger") {
    const e = editors.trigger as Editing<TriggerRow>;
    return done(commitRow(draft.triggers, e, KEY_OF.trigger, "trigger"), (triggers) => ({ ...draft, triggers }), (index) => ({ ...editors, trigger: { index, row: e.row } }));
  }
  const e = editors.route as Editing<RouteRow>;
  return done(commitRow(draft.routes, e, KEY_OF.route, "route", routeProblem), (routes) => ({ ...draft, routes }), (index) => ({ ...editors, route: { index, row: e.row } }));
}

/** Jira is connected when a base URL, an email, and a token (file or env) are all present. The token value is never sent. */
export function jiraConnected(jira: SettingsDoc["jira"]): boolean {
  return Boolean(jira.baseUrl?.trim() && jira.email?.trim() && jira.token !== "not set");
}
