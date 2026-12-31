// Several issues in one task. The page and the server both use it, so nothing here needs Node.
import { keyLabel, type HistoryEntry, type OtherIssue, type Task } from './task.js'

/** What an agent decided about one issue. */
export interface Decision {
  /** Such as `owner/repo#12`. */
  issue: string
  /** Whether it is worth a change. */
  worth: boolean
  why: string
}

export interface Decisions {
  /** Whether any of them is worth a change. */
  any: boolean
  issues: Decision[]
}

export interface DecidedIssue extends OtherIssue {
  /** Its name in the source, such as `owner/repo#12`. */
  name: string
  decision?: Decision
}

/** Every issue that the task is about, with the newest decision about it. `outputs` names what has decisions. */
export function issuesOf({ dedupeKey, rerun, title, text, url, others = [], firstTitle }: Task, history: HistoryEntry[]): DecidedIssue[] {
  const newest = decidedIn(history)?.decisions.issues ?? []
  // The agents of a rerun know the issue by its own name too.
  const key = rerun?.key ?? dedupeKey
  return [{ key, title: firstTitle ?? title, text, url }, ...others].map((issue) => {
    const name = keyLabel(issue.key)
    return { ...issue, name, decision: newest.find(({ issue: about }) => about === name) }
  })
}

export function decidedIn(history: HistoryEntry[]): { visit: string; output: string; decisions: Decisions } | undefined {
  const last = history.findLast((entry) => entry.type === 'visit.finished' && entry.decides !== undefined)
  return last?.type === 'visit.finished' ? { visit: last.visit, output: last.decides!, decisions: last.output[last.decides!] as Decisions } : undefined
}

/** What is wrong with the decisions, in words for their agent. */
export function wrongDecisions(output: string, { any, issues }: Decisions, names: string[]): string[] {
  const about = issues.map(({ issue }) => issue)
  return [
    ...names.filter((name) => !about.includes(name)).map((name) => `\`${output}.issues\` leaves out ${name}.`),
    ...[...new Set(about)].filter((name) => !names.includes(name)).map((name) => `\`${output}.issues\` has ${name}, which this task isn't about.`),
    ...[...new Set(about.filter((name, index) => about.indexOf(name) !== index))].map((name) => `\`${output}.issues\` has ${name} more than once.`),
    ...(any === issues.some(({ worth }) => worth) ? [] : [`\`${output}.any\` must be ${!any}, because ${any ? 'no issue is' : 'an issue is'} worth a change.`]),
  ]
}
