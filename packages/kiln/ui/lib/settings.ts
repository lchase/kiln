// Pure helpers for the Settings page: no DOM and no imports, so node tests can load this file.

export interface SettingsDoc {
  path: string;
  revision: string;
  repos: Record<string, unknown>;
  stallTimeoutMs?: number;
  maxAttempts?: number;
  keepWorktrees?: boolean;
  maxFixRounds?: number;
  maxSameFingerprint?: number;
  dailyDollarCap?: number;
  maxConcurrent?: number;
  adapter?: "mock" | "claude-code";
  sandbox?: { mode?: "off" | "docker" | "microvm"; allowDomains?: string[] };
  triggers: unknown[];
  routes: unknown[];
  jira: { baseUrl?: string; email?: string; token: string };
  spentToday?: number;
  sandboxCheck?: { on: boolean; problem?: string };
  board: { theme: string };
  defaults: {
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
}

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

/**
 * The PUT body for the form sections. A key left out of the body is cleared on the server for the limits, so every
 * limit is sent. Triggers, routes, Jira and the overlay are left out so the file keeps them, and repos go back as read.
 */
export function formBody(doc: SettingsDoc, draft: Draft): Record<string, unknown> {
  const body: Record<string, unknown> = { revision: doc.revision, repos: doc.repos };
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
  return body;
}

/** The body that saves only the theme: the form as last saved, plus the new theme. */
export function themeBody(doc: SettingsDoc, theme: string): Record<string, unknown> {
  return { ...formBody(doc, draftOf(doc)), board: { theme } };
}

const LABELS: [keyof Draft, string, string][] = [
  ["maxConcurrent", "Limits and retries", "Jobs at once"],
  ["dailyDollarCap", "Limits and retries", "Daily spending cap"],
  ["stallTimeout", "Limits and retries", "Stop a silent run after"],
  ["maxAttempts", "Limits and retries", "Attempts per job"],
  ["maxSameFingerprint", "Limits and retries", "Stop after the same failure"],
  ["maxFixRounds", "Limits and retries", "Fix rounds on a pull request"],
  ["adapter", "Limits and retries", "Agent"],
  ["keepWorktrees", "Limits and retries", "Keep finished worktrees"],
  ["sandboxOn", "Sandbox", "Run agents in Docker"],
  ["domains", "Sandbox", "Sites agents may reach"],
  ["file", "Edit the file", "kiln.config.json"],
];

/** Each field whose draft differs from the saved one, in section order. */
export function changesOf(saved: Draft, draft: Draft): Change[] {
  return LABELS.filter(([key]) => saved[key] !== draft[key]).map(([, section, field]) => ({ section, field }));
}

/** "in Limits and retries: Jobs at once, Agent; in Sandbox: Sites agents may reach" */
export function summary(changes: readonly Change[]): string {
  const groups = new Map<string, string[]>();
  for (const change of changes) groups.set(change.section, [...(groups.get(change.section) ?? []), change.field]);
  return [...groups].map(([section, fields]) => `in ${section}: ${fields.join(", ")}`).join("; ");
}

/** Same ids and titles as SETTINGS_SECTIONS in serve-page.ts. */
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

/** Sections the new page can edit. The rest link to the classic page until they are ported. */
export const PORTED: readonly SectionId[] = ["limits", "sandbox", "appearance", "file"];

export const THEMES: readonly { id: string; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
  { id: "gruvbox", label: "Gruvbox" },
];
