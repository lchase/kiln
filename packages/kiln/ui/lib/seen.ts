const KEY = "kiln-seen"; // same key as the old pages: job id to the latest event time you looked at

export function readSeen(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, at]) => typeof at === "string" && at));
  } catch {
    return {};
  }
}

export function markSeen(jobId: string, latest: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readSeen(), [jobId]: latest }));
  } catch {
    /* private mode */
  }
}
