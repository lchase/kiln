import type { TriggerRowDoc } from "./types.js";
import { cronPhrase } from "./time.js";

/** A piece of a rule's sentence. `strong` pieces are the facts a person scans for. */
export interface Piece {
  text: string;
  strong?: boolean;
}

/** "5m" reads as "every 5 minutes", "2h" as "every 2 hours". Anything else is shown as written. */
export function everyPhrase(every: string): string {
  const match = /^(\d+)([smh])$/.exec(every);
  if (!match) return every;
  const n = Number(match[1]);
  const unit = { s: "second", m: "minute", h: "hour" }[match[2] as "s" | "m" | "h"];
  return n === 1 ? `every ${unit}` : `every ${n} ${unit}s`;
}

const capital = (text: string): string => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

/** One rule read aloud: when it looks, what it looks for, and what it starts. */
export function triggerSentence(row: TriggerRowDoc): Piece[] {
  if (row.kind === "schedule") {
    const pieces: Piece[] = [
      { text: capital(cronPhrase(row.schedule)), strong: true },
      { text: ", look for pull requests labeled " },
      { text: row.label ?? "the review label", strong: true },
      { text: " in your repos and start a review for each." },
    ];
    if (row.maxNew !== undefined) {
      pieces.push({ text: " At most " }, { text: String(row.maxNew), strong: true }, { text: " new per check" });
      if (row.maxQueued !== undefined) {
        pieces.push({ text: " and " }, { text: String(row.maxQueued), strong: true }, { text: " queued or running at once" });
      }
      pieces.push({ text: "." });
    }
    if (row.repoLabels?.length) {
      pieces.push({ text: ` ${row.repoLabels.map((entry) => `${entry.repo} uses ${entry.label}`).join(", ")}.` });
    }
    return pieces;
  }
  if (row.kind === "jira") {
    return [
      { text: capital(everyPhrase(row.schedule)), strong: true },
      { text: ", check Jira for issues that match and start a job for each new one." },
    ];
  }
  if (row.kind === "pr") {
    return [
      { text: "When a reviewer comments or a check fails" },
      { text: " on a pull request Kiln opened", strong: true },
      { text: ", run a fix round." },
    ];
  }
  return [{ text: `${row.kind} ${row.schedule}`.trim() }];
}

/** What the chip on a rule says. A rule is failing when its latest error is not older than its latest fire. */
export function triggerState(row: TriggerRowDoc): "disabled" | "failing" | "enabled" {
  if (!row.enabled) return "disabled";
  const error = Date.parse(row.lastErrorAt ?? "");
  const fire = Date.parse(row.lastFire ?? "");
  if (row.lastError && Number.isFinite(error) && (!Number.isFinite(fire) || error >= fire)) return "failing";
  return "enabled";
}

/** The last outcomes, oldest first, as a dot each: a job made, a fire that made none, a skip, or a failure. */
export function outcomeDots(recent: TriggerRowDoc["recent"], limit = 5): ("made" | "fired" | "skipped" | "failed")[] {
  const kinds: Record<string, "made" | "fired" | "skipped" | "failed"> = {
    "trigger.routed": "made",
    "trigger.fired": "fired",
    "trigger.skipped": "skipped",
    "trigger.failed": "failed",
  };
  return recent
    .slice(0, limit)
    .map((item) => kinds[item.event])
    .filter((kind): kind is "made" | "fired" | "skipped" | "failed" => kind !== undefined)
    .reverse();
}
