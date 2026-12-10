import type { CardView, InboxGlance, PipelineView } from "./types.js";

/** The Needs you lane shows this many Inbox rows; the rest wait behind "+N more in Inbox". */
export const NEEDS_YOU_SHOWN = 3;

/** The top rows for the lane and how many are left in the Inbox. Order is the Inbox's own. */
export function needsYouSplit(items: readonly InboxGlance[], max = NEEDS_YOU_SHOWN): { shown: InboxGlance[]; more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** `+2 more in Inbox`; empty when everything fits. */
export const moreText = (more: number): string => (more > 0 ? `+${more} more in Inbox` : "");

/** `Quiet for 9m in Reviews` for a quiet or stalled running job; empty while it is working. */
export function quietLine(r: NonNullable<CardView["running"]>): string {
  if (r.liveness.kind !== "quiet" && r.liveness.kind !== "stalled") return "";
  const where = r.step ? ` in ${r.step.label}` : "";
  const minutes = /(\d+)m/.exec(r.liveness.label ?? "")?.[1];
  return r.liveness.kind === "stalled" ? `Stalled${where}` : `Quiet for ${minutes ?? "a few"}${minutes ? "m" : " minutes"}${where}`;
}

/** The Done lane holds today's finished work; "Show N older" reveals the rest. */
export function doneToday(cards: readonly CardView[]): CardView[] {
  return cards.filter((c) => c.column === "done" && c.done?.today === true);
}

/** `1 fix round`, `0 fix rounds`; empty when the count is unknown. */
export function fixRounds(n: number | undefined): string {
  return n === undefined ? "" : `${n} fix ${n === 1 ? "round" : "rounds"}`;
}

/** The header line: `3 running · 5 need you · 2 queued · $6.40 today`. */
export function statusLine(view: Pick<PipelineView, "counts" | "inbox" | "stats">): string {
  const need = view.inbox.total;
  return [
    `${view.counts.running} running`,
    `${need} ${need === 1 ? "needs" : "need"} you`,
    `${view.counts.queued} queued`,
    `$${view.stats.spendUsd.toFixed(2)} today`,
  ].join(" · ");
}
