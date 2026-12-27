import { ownFailures, pullRequestChecks, type HistoryEntry, type PullRequestCheck } from '../task.js'
import { failureId } from './same-failure.js'

/** How many rounds the pull request had, for whatever reason, and how many it may have. One that only merged the main branch
 * without a conflict doesn't count, because main can move often. */
export function countRounds(history: HistoryEntry[], maxRounds: number): { count: number; limit: number } {
  let count = 0
  let limit = maxRounds
  let onlyMerges = false
  for (const entry of history) {
    if (entry.type === 'round.started') {
      onlyMerges = entry.update !== undefined
      if (!onlyMerges) count++
    }
    if (entry.type === 'round.finished') onlyMerges = false
    if (entry.type === 'visit.started' && onlyMerges) {
      onlyMerges = false
      count++
    }
    // Yours come on top of what it had by then.
    if (entry.type === 'rounds.added' && entry.visit === undefined) limit = Math.max(limit, count + entry.rounds)
  }
  return { count, limit }
}

/** What else changes in a log although the failure is the same: commits, places in files, and how many tests passed. */
const VOLATILE = [/\b[\da-f]{40}\b/g, /\b(?=[a-z]*\d)(?=\d*[a-z])[\da-f]{7,12}\b/g, /(?<=\.\w+):\d+(?::\d+)?\b/g, /\b\d+ (?=pass(?:ed|ing)\b)/g, /\(\d+\)/g]

const idOf = ({ log }: PullRequestCheck) => failureId({ log: VOLATILE.reduce((rest, pattern) => rest.replace(pattern, '…'), log ?? '') }, ['exitCode'])

/** Whether all of these already failed in the same way before a round that was pushed. One that is new, or fails in another
 * way now, is reason enough for another round. */
export function haveComeBack(failed: PullRequestCheck[], history: HistoryEntry[]): boolean {
  const pushed = new Set(history.flatMap((entry) => (entry.type === 'round.finished' && entry.result === 'pushed' ? [entry.round] : [])))
  const workedOn = history.flatMap((entry) => (entry.type === 'round.started' && pushed.has(entry.round) ? ownFailures(pullRequestChecks(history, entry.position)) : []))
  return failed.every((check) => {
    const id = idOf(check)
    return id !== undefined && workedOn.some((before) => before.name === check.name && idOf(before) === id)
  })
}

/** The number of the next round. All of them have one, also those that don't count. */
export const nextNumber = (history: HistoryEntry[]) => history.filter(({ type }) => type === 'round.started').length + 1
