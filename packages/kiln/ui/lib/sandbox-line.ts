/** The shell footer's read-only line, "Sandbox: docker · tick 30s". Nothing when the sandbox is off or unknown. */
export function sandboxLine(board: { sandbox?: string; tickSeconds?: number | null }): string | undefined {
  if (!board.sandbox || board.sandbox === "off") return undefined;
  return `Sandbox: ${board.sandbox}${board.tickSeconds ? ` \u00b7 tick ${board.tickSeconds}s` : ""}`;
}
