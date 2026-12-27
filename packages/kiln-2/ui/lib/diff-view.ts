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
