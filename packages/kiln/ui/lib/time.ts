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
