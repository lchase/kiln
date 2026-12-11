export interface Mark {
  from: number;
  to: number;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Where in the text to put the marker for a yak message. A syntax error says `at line N`. A workflow error names a
 * step, as in `step "build": needs artifact ...`, so the marker goes on that step's `id:` line. Anything else lands on
 * the first line, so a refusal is never invisible.
 */
export function errorMark(text: string, message: string): Mark {
  const lines = text.split("\n");
  let line = Number(/\bline (\d+)/i.exec(message)?.[1] ?? 0);
  if (!line) {
    const step = /step "([^"]+)"/.exec(message)?.[1];
    if (step) {
      const id = new RegExp(`^\\s*-?\\s*id:\\s*['"]?${escape(step)}['"]?\\s*(#.*)?$`);
      line = lines.findIndex((candidate) => id.test(candidate)) + 1;
    }
  }
  line = Math.min(Math.max(line || 1, 1), lines.length);
  const from = lines.slice(0, line - 1).reduce((offset, candidate) => offset + candidate.length + 1, 0);
  return { from, to: from + (lines[line - 1]?.length ?? 0) };
}

/** The first line of a yak message, for a one-line status. */
export const firstLine = (message: string): string => message.split("\n").find((line) => line.trim()) ?? message;
