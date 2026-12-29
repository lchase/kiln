/** What is different on every run although nothing changed. */
const VOLATILE = [
  // Colors
  /\u001b\[[\d;]*m/g,
  // Dates and times of day
  /\b\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?/g,
  /\b\d\d:\d\d:\d\d(?:[.,]\d+)?\b/g,
  // How long something took
  /\b\d+(?:\.\d+)?\s?(?:ms|s|secs?|seconds?|mins?|minutes?)\b/g,
  // Addresses in memory, and folders made for one run
  /\b0x[\da-f]+\b/gi,
  /\/tmp\/[^\s"':)]+/g,
]

/**
 * Names a failure, so that two can be compared: the whole output that a rule looked at, without what changes on every
 * run. Undefined when it has no text besides the field in the rule. The same count of failed tests can be other tests.
 */
export function failureId(output: unknown, field: string[]): string | undefined {
  if (!hasText(output, field)) return undefined
  return JSON.stringify(output, (_, value: unknown) => (typeof value === 'string' ? withoutVolatile(value) : value))
}

/** On one line, without what changes on every run. */
export const withoutVolatile = (text: string) => VOLATILE.reduce((rest, pattern) => rest.replace(pattern, '…'), text).replace(/\s+/g, ' ').trim()

function hasText(value: unknown, except: string[] | undefined): boolean {
  if (except?.length === 0) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(value).some(([name, inside]) => hasText(inside, except?.[0] === name ? except.slice(1) : undefined))
}
