/** `5m ago`, `3h ago`, `2d ago`; empty for a missing or unreadable time. */
export function ago(iso: string | undefined): string {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return "";
  const mins = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** The browser's own format, like the old pages: `Dec 7, 2026, 3:04 PM`. Empty for an unreadable time. */
export function localTime(iso: string | undefined): string {
  const at = new Date(iso ?? "");
  return Number.isFinite(at.getTime()) ? at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
}

/** `$1.20`. */
export const dollars = (value: number): string => `$${value.toFixed(2)}`;

/** "0 * * * *" reads as "every hour"; any cron this does not recognise is shown as written. */
export function cronPhrase(cron: string): string {
  if (cron === "0 * * * *") return "every hour";
  const minutes = /^\*\/(\d+) \* \* \* \*$/.exec(cron);
  return minutes ? `every ${minutes[1]} minutes` : cron;
}
