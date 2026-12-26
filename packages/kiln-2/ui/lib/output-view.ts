/** How to show a stage output, picked from the shape of its value so any factory schema works. */
export type OutputShape =
  | { kind: 'text'; text: string }
  | { kind: 'scalar'; text: string }
  | { kind: 'empty' }
  | { kind: 'strings'; items: string[] }
  | { kind: 'object'; entries: [string, unknown][] }
  | { kind: 'rows'; columns: string[]; rows: Record<string, unknown>[] }
  | { kind: 'blocks'; items: Record<string, unknown>[] }
  | { kind: 'list'; items: unknown[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFlat = (value: unknown) => value === null || typeof value !== 'object'

/** Sorts a value into the shape it is shown as. */
export function shapeOf(value: unknown): OutputShape {
  if (typeof value === 'string') return { kind: 'text', text: value }
  if (Array.isArray(value)) {
    if (value.length === 0) return { kind: 'empty' }
    if (value.every((item) => typeof item === 'string')) return { kind: 'strings', items: value }
    if (value.every(isRecord)) {
      // A table only when every object has the same flat keys; otherwise one block per object.
      const columns = Object.keys(value[0] ?? {})
      const same = value.every((row) => {
        const keys = Object.keys(row)
        return keys.length === columns.length && columns.every((key) => key in row && isFlat(row[key]))
      })
      return same && columns.length > 0 ? { kind: 'rows', columns, rows: value } : { kind: 'blocks', items: value }
    }
    return { kind: 'list', items: value }
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    return entries.length === 0 ? { kind: 'empty' } : { kind: 'object', entries }
  }
  return { kind: 'scalar', text: value === undefined ? 'undefined' : JSON.stringify(value) }
}

/** A piece of inline markdown. Only plain text, so nothing in it can become HTML. */
export type InlineToken = { kind: 'text' | 'code' | 'strong' | 'em'; text: string }

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*)\*/g

/** Splits a string into text, `code`, **bold** and *italic* pieces. */
export function inlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) tokens.push({ kind: 'text', text: text.slice(last, match.index) })
    if (match[1] !== undefined) tokens.push({ kind: 'code', text: match[1] })
    else if (match[2] !== undefined) tokens.push({ kind: 'strong', text: match[2] })
    else tokens.push({ kind: 'em', text: match[3] ?? '' })
    last = match.index + match[0].length
  }
  if (last < text.length) tokens.push({ kind: 'text', text: text.slice(last) })
  return tokens
}
