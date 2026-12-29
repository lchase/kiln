// How a file's diff reads on the page. No React in here, so tests can call it directly.
export interface DiffLine {
  kind: 'hunk' | 'added' | 'removed' | 'same'
  text: string
  /** Its number in the new file. A removed line has none. */
  line?: number
}

export function linesOf(diff: string): DiffLine[] {
  if (diff === '') return []
  let next = 0
  return diff.split('\n').flatMap((text): DiffLine[] => {
    const hunk = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      next = Number(hunk[1])
      return [{ kind: 'hunk', text }]
    }
    if (text.startsWith('+')) return [{ kind: 'added', text, line: next++ }]
    if (text.startsWith('-')) return [{ kind: 'removed', text }]
    // Such as `\ No newline at end of file`.
    if (text.startsWith('\\')) return []
    return [{ kind: 'same', text, line: next++ }]
  })
}

/** One line of the new file with those of the diff before it, and one after. Empty when the diff doesn't show it. */
export function around(lines: DiffLine[], line: number, before = 4): DiffLine[] {
  const at = lines.findIndex((other) => other.line === line)
  if (at === -1) return []
  const start = Math.max(lines.findLastIndex(({ kind }, index) => kind === 'hunk' && index < at) + 1, at - before)
  const next = lines[at + 1]
  return lines.slice(start, next && next.kind !== 'hunk' ? at + 2 : at + 1)
}
