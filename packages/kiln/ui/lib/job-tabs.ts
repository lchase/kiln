/** The job page's tabs. No imports: node tests load this file directly. */

export type JobTab = "activity" | "changes" | "log";

export const LOG_LINES = 400;

// The server accepts `?tab=overview|live|changes|log|timeline`. The first two are old names for Activity.
const ALIAS: Record<string, JobTab> = { overview: "activity", live: "activity" };

/** The tab an address names (`?tab=changes` or `#changes`), if it is one that exists on this page. */
export function tabFromUrl(search: string, hash: string, available: readonly JobTab[]): JobTab | undefined {
  const named = new URLSearchParams(search).get("tab") ?? hash.replace(/^#/, "");
  const tab = ALIAS[named] ?? named;
  return available.find((item) => item === tab);
}

/** The last `max` lines of a log, and how many were cut off the top. */
export function tailLines(text: string, max = LOG_LINES): { text: string; cut: number } {
  const lines = text.replace(/\n$/, "").split("\n");
  if (lines.length <= max) return { text: lines.join("\n"), cut: 0 };
  return { text: lines.slice(-max).join("\n"), cut: lines.length - max };
}
