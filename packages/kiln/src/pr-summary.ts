import { createHash } from "node:crypto";

/**
 * The plain-language lead of a pull request body, wrapped in a marker so a later fix round can find and replace it
 * without touching the rest of the body. The opening marker carries a hash of the text Kiln wrote, so a lead that
 * someone edited by hand is recognised and left alone.
 */
const OPEN = /<!-- kiln:summary ([0-9a-f]{16}) -->\n/;
const CLOSE = "\n<!-- /kiln:summary -->";

/** The longest revised lead Kiln writes. A fix agent that rambles does not get to rewrite the whole description. */
export const MAX_SUMMARY_CHARS = 2_000;

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

export function summaryBlock(text: string): string {
  const clean = text.trim();
  return `<!-- kiln:summary ${hashOf(clean)} -->\n${clean}${CLOSE}`;
}

export type SummaryRevision = { body: string } | { skipped: "no-block" | "edited" };

/** The body with its marked lead replaced by `next`, or why it was left as it is. */
export function reviseSummary(body: string, next: string): SummaryRevision {
  const open = OPEN.exec(body);
  if (!open) return { skipped: "no-block" };
  const start = open.index + open[0].length;
  const end = body.indexOf(CLOSE, start);
  if (end < 0) return { skipped: "no-block" };
  if (hashOf(body.slice(start, end)) !== open[1]) return { skipped: "edited" };
  return { body: body.slice(0, open.index) + summaryBlock(next) + body.slice(end + CLOSE.length) };
}
