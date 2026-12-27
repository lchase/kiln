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

/** Where a link in someone's text leads. Undefined for one that isn't to a website. */
export function hostOf(href: string | undefined): string | undefined {
  if (!href || !/^https?:\/\//i.test(href)) return undefined
  return URL.canParse(href) ? new URL(href).host : undefined
}
