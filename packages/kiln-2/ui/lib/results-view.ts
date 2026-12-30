// How the Results page reads. No React in here, so tests can call it directly.
import { resultsOf, stepsOf, usageOf, type FinishedTask, type Results } from '../../src/results.js'
import type { TaskRecord } from '../../src/task.js'
import { costLabel, kindOf, steppedInLabel, waitLabel } from '@/lib/task-view'

/** How far back you can look, in weeks. */
export const PERIODS = [1, 4, 12] as const
export const PERIOD_AT_FIRST = 4
export const periodLabel = (weeks: number) => (weeks === 1 ? 'Last week' : `Last ${weeks} weeks`)
const WEEK_MS = 7 * 24 * 60 * 60_000

export interface Wanted {
  /** Undefined for everything since the first task. */
  weeks?: number
  repo?: string
  kind?: string
}

/** The tasks that ended then, and those of the same length of time before. */
export function pickTasks(all: FinishedTask[], { weeks, repo, kind }: Wanted, now: Date): { tasks: FinishedTask[]; before: FinishedTask[] } {
  const fitting = all.filter((task) => (repo === undefined || task.repo === repo) && (kind === undefined || kindOf(task).key === kind))
  if (weeks === undefined) return { tasks: fitting, before: [] }
  const age = ({ record }: FinishedTask) => (now.getTime() - Date.parse(record.endedAt)) / (weeks * WEEK_MS)
  return { tasks: fitting.filter((task) => age(task) < 1), before: fitting.filter((task) => age(task) >= 1 && age(task) < 2) }
}

export interface Measure {
  name: string
  value: string
  /** What the number is made of. */
  about: string
  /** The same number for the time before. Missing when nothing ended then. */
  before?: string
  /** The tasks behind it, the ones to look at first. */
  tasks: FinishedTask[]
  /** What each of them adds to it. */
  each: (task: FinishedTask) => string
}

const changes = (count: number) => (count === 1 ? '1 change' : `${count} changes`)
const cost = (task: FinishedTask) => costLabel(task.record.usage)
const by = (tasks: FinishedTask[], value: (task: FinishedTask) => number) => tasks.toSorted((a, b) => value(b) - value(a))
const byCost = (tasks: FinishedTask[]) => by(tasks, ({ record: { usage } }) => usage.usd ?? 0)
const oneDecimal = (value: number) => String(Math.round(value * 10) / 10)

/** The numbers about changes. Empty when none has ended. */
export function changeMeasures(tasks: FinishedTask[], earlier: FinishedTask[] = []): Measure[] {
  const now = resultsOf(tasks)
  const before = resultsOf(earlier)
  if (now.changes.length === 0) return []
  const lost = now.lost.length > 0 ? ` ${costLabel(now.lostUsage)} of it went into ${changes(now.lost.length)} that came to nothing.` : ''
  const measure = (name: string, valueOf: (results: Results) => string | undefined, rest: Omit<Measure, 'name' | 'value' | 'before'>): Measure => ({ name, value: valueOf(now) ?? '–', before: valueOf(before), ...rest })
  return [
    measure('Cost of a merged change', ({ perMerged }) => perMerged && costLabel(perMerged), {
      about: now.merged.length > 0 ? `${costLabel(now.usage)} in all, for ${changes(now.merged.length)} that ${now.merged.length === 1 ? 'was' : 'were'} merged.${lost}` : `None was merged, and ${costLabel(now.usage)} went into them.`,
      tasks: byCost(now.changes),
      each: cost,
    }),
    measure('Merged', ({ merged, changes: all }) => (all.length > 0 ? `${merged.length} of ${all.length}` : undefined), {
      about: now.lost.length === 0 ? 'Every change that ended was merged.' : `${changes(now.lost.length)} ended without a merge.`,
      tasks: [...now.lost, ...now.merged],
      each: ({ record, pullRequest }) => resultLabel(record, pullRequest),
    }),
    measure('You stepped in', ({ stepsPerChange }) => (stepsPerChange === undefined ? undefined : `${oneDecimal(stepsPerChange)} per change`), {
      about: now.needingMore.length === 0 ? 'Only for approvals.' : `${now.needingMore.length} of ${changes(now.changes.length)} needed more than approvals: an answer, help, or work sent back.`,
      tasks: by(now.changes, (task) => (stepsOf(task) - task.record.steppedIn.approvals) * 1000 + stepsOf(task)),
      each: ({ record }) => steppedInLabel(record.steppedIn),
    }),
    measure('From ticket to merge', ({ timeToMerge }) => timeToMerge && waitLabel(timeToMerge.totalMs), {
      about: now.timeToMerge ? `Half of them took longer than this. In the middle, agents worked for ${waitLabel(now.timeToMerge.workMs)} and it waited for you for ${waitLabel(now.timeToMerge.yourMs)}.` : 'None was merged.',
      tasks: by(now.merged, ({ record }) => record.totalMs),
      each: ({ record }) => waitLabel(record.totalMs),
    }),
  ]
}

/** Work that isn't meant to end with a merged pull request of Kiln's. Leaves out what there was none of. */
export function otherMeasures(tasks: FinishedTask[], earlier: FinishedTask[] = []): Measure[] {
  const now = resultsOf(tasks)
  const before = resultsOf(earlier)
  const groups: [string, (results: Results) => FinishedTask[]][] = [
    ['Reviews of pull requests', ({ reviews }) => reviews],
    ['Dependency updates', ({ updates }) => updates],
    ['Ended without a pull request, as planned', ({ others }) => others],
  ]
  return groups.flatMap(([name, of]) => {
    const all = of(now)
    if (all.length === 0) return []
    const value = (some: FinishedTask[]) => `${costLabel(usageOf(some))} for ${some.length}`
    return [{ name, value: value(all), about: '', before: of(before).length > 0 ? value(of(before)) : undefined, tasks: byCost(all), each: cost }]
  })
}

export function resultLabel({ result }: Pick<TaskRecord, 'result'>, pullRequest?: string): string {
  switch (result) {
    case 'merged':
      return 'Merged'
    case 'closed':
      return 'Pull request closed'
    case 'done':
      return 'Done'
    case 'rejected':
      return 'Rejected'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      // Kiln stopped looking at it then, so it may have been merged since.
      return pullRequest ? 'Cancelled with its pull request open' : 'Cancelled'
  }
}

/** What isn't in the numbers, so that nobody takes them for more than they are. */
export function leftOut(tasks: FinishedTask[]): string[] {
  const failed = tasks.filter(({ record }) => record.result === 'failed').length
  const unknown = tasks.filter(({ record }) => record.unknownCosts > 0).length
  return [
    ...(failed > 0 ? [`${failed === 1 ? '1 failed task counts' : `${failed} failed tasks count`} once you end ${failed === 1 ? 'it' : 'them'} or have ${failed === 1 ? 'it' : 'them'} tried again.`] : []),
    ...(unknown > 0 ? [`The cost of ${unknown === 1 ? '1 task is' : `${unknown} tasks is`} higher than shown, because an agent was stopped or gave no price.`] : []),
  ]
}
