// Lists that an agent suggests, for you to tick what becomes a task. The page and the server both use it, so nothing here needs Node.
import type { CheckResult, HistoryEntry } from './task.js'

/** The source of tasks that you ticked in such a list. */
export const SUGGESTION = 'suggestion'

export interface Suggestion {
  /** Names it the same way in every run, such as `src/export.ts#oldFormat`. */
  id: string
  title: string
  /** The ticket, if you tick it. */
  text: string
  /** For a flaky test: the command that ended differently, and the test's name in its output. */
  check?: string
  test?: string
}

export interface Suggestions {
  /** Whether there is anything on the list. */
  any: boolean
  items: Suggestion[]
}

/** What you did with a list. */
export interface PickedSuggestions {
  /** Each with the key of the task that it became. */
  picked: { id: string; title: string; key: string }[]
  turnedDown: { id: string; title: string }[]
}

/** One from an earlier run that isn't to come up again. */
export interface KnownSuggestion {
  id: string
  title: string
  why: 'turned down' | 'has a task'
}

/** The list that a visit made. Undefined when it made none. */
export function suggestedIn(history: HistoryEntry[], visit: string): { output: string; list: Suggestions } | undefined {
  const made = history.find((entry) => entry.type === 'visit.finished' && entry.visit === visit)
  return made?.type === 'visit.finished' && made.suggests !== undefined ? { output: made.suggests, list: made.output[made.suggests] as Suggestions } : undefined
}

/** How a command ended when it ran several times on the same code. */
export interface RepeatedCheck {
  command: string
  passed: number
  failed: number
  /** What it printed when it failed, each different one once. */
  failures: string[]
}

export function repeatedChecks(results: CheckResult[]): RepeatedCheck[] {
  return [...new Set(results.map(({ command }) => command))].map((command) => {
    const runs = results.filter((result) => result.command === command)
    const failures = runs.filter(({ exitCode }) => exitCode !== 0).map(({ output }) => output)
    return { command, passed: runs.length - failures.length, failed: failures.length, failures: [...new Set(failures)] }
  })
}

/** Only these show that something is flaky. One that always fails is just broken. */
export const endedDifferently = ({ passed, failed }: RepeatedCheck) => passed > 0 && failed > 0

export const repeatedLabel = ({ command, passed, failed }: RepeatedCheck) => `${command} failed in ${failed} of ${passed + failed} runs`

/** What is wrong with a list, in words for its agent. */
export function wrongSuggestions(output: string, { any, items }: Suggestions, known: KnownSuggestion[], repeated?: RepeatedCheck[]): string[] {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const wrong = any === items.length > 0 ? [] : [`\`${output}.any\` must be ${!any}, because \`${output}.items\` has ${items.length === 0 ? 'nothing' : 'something'}.`]
  for (const [index, { id, title, check = '', test = '' }] of items.entries()) {
    if (items.findIndex((other) => same(other.id, id)) !== index) wrong.push(`\`${output}.items\` has "${id}" more than once.`)
    const before = known.find((other) => same(other.id, id) || same(other.title, title))
    if (before) wrong.push(`"${id}" ${before.why === 'turned down' ? `was turned down before, as "${before.id}"` : `has a task already, as "${before.id}"`}. Take it out.`)
    if (!repeated) continue
    const found = repeated.find(({ command }) => command === check)
    if (!found || !endedDifferently(found)) wrong.push(`"${check}" isn't one of the commands that ended differently on the same code, so it doesn't show that "${id}" is flaky.`)
    else if (test.trim() === '' || !found.failures.some((printed) => printed.includes(test))) wrong.push(`No failed run of "${check}" printed "${test}". Give the test's name exactly as it is printed there.`)
  }
  return wrong
}
