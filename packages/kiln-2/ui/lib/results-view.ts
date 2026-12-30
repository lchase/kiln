// How the Results page reads. No React in here, so tests can call it directly.
import { counts, isUndone, resultsOf, stepsOf, usageOf, type FinishedTask, type Results } from '../../src/results.js'
import type { SteppedIn, TaskRecord } from '../../src/task.js'
import { costLabel, kindOf, steppedInLabel, tokensLabel, waitLabel } from '@/lib/task-view'

/** How far back you can look, in weeks. */
export const PERIODS = [1, 4, 12] as const
export const PERIOD_AT_FIRST = 4
export const periodLabel = (weeks: number) => (weeks === 1 ? 'Last week' : `Last ${weeks} weeks`)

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
  const start = daysBefore(now, weeks * 7 - 1)
  const earlier = daysBefore(now, weeks * 14 - 1)
  return { tasks: fitting.filter((task) => endOf(task) >= start), before: fitting.filter((task) => endOf(task) >= earlier && endOf(task) < start) }
}

const endOf = ({ record }: FinishedTask) => new Date(record.endedAt)
/** The start of a day, `days` before today. */
const daysBefore = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)

/** What ended in one stretch of time. */
export interface Stretch {
  label: string
  merged: FinishedTask[]
  lost: FinishedTask[]
}

/** More columns than this are too thin on a phone. */
const MAX_STRETCHES = 28

/** The changes that ended, by day, or by several days when there would be too many. The last one ends today. Without `weeks`, it begins with the first change. */
export function stretchesOf(tasks: FinishedTask[], weeks: number | undefined, now: Date): Stretch[] {
  const { merged, lost } = resultsOf(tasks)
  const first = Math.min(...[...merged, ...lost].map((task) => endOf(task).getTime()))
  const days = weeks !== undefined ? weeks * 7 : Math.max(7, Math.ceil((now.getTime() - first) / DAY_MS) + 1)
  const length = days <= MAX_STRETCHES ? 1 : 7 * Math.ceil(days / 7 / MAX_STRETCHES)
  const count = Math.ceil(days / length)
  return Array.from({ length: count }, (_, index) => {
    const after = (count - index - 1) * length
    const [start, last, end] = [daysBefore(now, after + length - 1), daysBefore(now, after), daysBefore(now, after - 1)]
    const inside = (task: FinishedTask) => endOf(task) >= start && endOf(task) < end
    return { label: length === 1 ? dayLabel(start) : `${dayLabel(start)} to ${dayLabel(last)}`, merged: merged.filter(inside), lost: lost.filter(inside) }
  })
}

const DAY_MS = 24 * 60 * 60_000
export const dayLabel = (day: Date) => day.toLocaleDateString([], { month: 'short', day: 'numeric' })

/** What a chart is drawn with: dollars, or tokens as long as no agent has given a price. */
export function amountOf(tasks: FinishedTask[]): { of: (some: FinishedTask[]) => number; format: (value: number) => string } {
  if (usageOf(tasks).usd !== undefined) return { of: (some) => usageOf(some).usd ?? 0, format: (value) => (value === 0 ? '$0' : costLabel({ tokens: 0, usd: value }).replace(/\.00$/, '')) }
  return { of: (some) => usageOf(some).tokens, format: tokensLabel }
}

/** A round number at or above this one, for the top of a chart. */
export function ceilingOf(value: number, isWhole = false): number {
  if (value <= 0) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  const top = power * [1, 2, 4, 5, 10].find((step) => step * power >= value * (1 - 1e-9))!
  return isWhole ? Math.max(1, Math.ceil(top)) : top
}

/** What you did for these changes, by kind. */
export function stepKinds(tasks: FinishedTask[]): { name: string; count: number; isPlanned: boolean }[] {
  const sum = (kind: keyof SteppedIn) => tasks.filter(counts).reduce((total, { record }) => total + record.steppedIn[kind], 0)
  return [
    { name: 'Approvals', count: sum('approvals'), isPlanned: true },
    { name: 'Questions answered', count: sum('questions'), isPlanned: false },
    { name: 'Help when it was stuck or failed', count: sum('help'), isPlanned: false },
    { name: 'Work sent back', count: sum('sentBack'), isPlanned: false },
  ]
}

export interface Measure {
  id: string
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

export const changes = (count: number) => (count === 1 ? '1 change' : `${count} changes`)
const cost = (task: FinishedTask) => costLabel(task.record.usage)
const by = (tasks: FinishedTask[], value: (task: FinishedTask) => number) => tasks.toSorted((a, b) => value(b) - value(a))
const byCost = (tasks: FinishedTask[]) => by(tasks, ({ record: { usage } }) => usage.usd ?? 0)
export const oneDecimal = (value: number) => String(Math.round(value * 10) / 10)

/** The numbers about changes. Empty when none has ended. */
export function changeMeasures(tasks: FinishedTask[], earlier: FinishedTask[] = []): Measure[] {
  const now = resultsOf(tasks)
  const before = resultsOf(earlier)
  if (now.changes.length === 0) return []
  const lost = now.lost.length > 0 ? ` ${costLabel(now.lostUsage)} of it went into ${changes(now.lost.length)} that came to nothing.` : ''
  const tooNew = now.merged.filter(({ record: { afterwards } }) => !afterwards?.undone && !afterwards?.isFinal).length
  const measure = (id: string, name: string, valueOf: (results: Results) => string | undefined, rest: Omit<Measure, 'id' | 'name' | 'value' | 'before'>): Measure => ({ id, name, value: valueOf(now) ?? '–', before: valueOf(before), ...rest })
  return [
    measure('cost', 'Cost of a merged change', ({ perMerged }) => perMerged && costLabel(perMerged), {
      about: now.merged.length > 0 ? `${costLabel(now.usage)} in all, for ${changes(now.merged.length)} that ${now.merged.length === 1 ? 'was' : 'were'} merged.${lost}` : `None was merged, and ${costLabel(now.usage)} went into them.`,
      tasks: byCost(now.changes),
      each: cost,
    }),
    measure('merged', 'Merged', ({ merged, changes: all }) => (all.length > 0 ? `${merged.length} of ${all.length}` : undefined), {
      about: now.lost.length === 0 ? 'Every change that ended was merged.' : `${changes(now.lost.length)} ended without a merge.`,
      tasks: [...now.lost, ...now.merged],
      each: ({ record, pullRequest }) => resultLabel(record, pullRequest),
    }),
    measure('steps', 'You stepped in', ({ stepsPerChange }) => (stepsPerChange === undefined ? undefined : `${oneDecimal(stepsPerChange)} per change`), {
      about: now.needingMore.length === 0 ? 'Only for approvals.' : `${now.needingMore.length} of ${changes(now.changes.length)} needed more than approvals: an answer, help, or work sent back.`,
      tasks: by(now.changes, (task) => (stepsOf(task) - task.record.steppedIn.approvals) * 1000 + stepsOf(task)),
      each: ({ record }) => steppedInLabel(record.steppedIn),
    }),
    measure('time', 'From ticket to merge', ({ timeToMerge }) => timeToMerge && waitLabel(timeToMerge.totalMs), {
      about: now.timeToMerge ? `Half of them took longer than this. In the middle, agents worked for ${waitLabel(now.timeToMerge.workMs)} and it waited for you for ${waitLabel(now.timeToMerge.yourMs)}.` : 'None was merged.',
      tasks: by(now.merged, ({ record }) => record.totalMs),
      each: ({ record }) => waitLabel(record.totalMs),
    }),
    measure('undone', 'Undone later', ({ undone, merged }) => (merged.length > 0 ? `${undone.length} of ${merged.length}` : undefined), {
      about: now.merged.length === 0 ? 'None was merged.' : `Merged changes that were reverted within 30 days, or mostly rewritten by then.${tooNew > 0 ? ` ${tooNew === 1 ? '1 of them is' : `${tooNew} of them are`} newer than that, so it can still happen.` : ''}`,
      tasks: by(now.merged, (task) => (isUndone(task) ? 2 : task.record.afterwards?.undone ? 1 : 0)),
      each: afterwardsLabel,
    }),
  ]
}

/** What became of it after the merge. */
function afterwardsLabel({ record: { afterwards } }: FinishedTask): string {
  if (afterwards?.isExcused) return "Undone, but not Kiln's fault"
  if (afterwards?.undone) return afterwards.undone.how === 'reverted' ? 'Reverted' : 'Mostly rewritten'
  return afterwards?.isFinal ? STILL_THERE : NOT_YET
}

const STILL_THERE = 'Still there after 30 days'
const NOT_YET = 'Not 30 days old yet'

/** What became of all that were merged, by kind. The usual ones always show. */
export function afterwardsKinds(merged: FinishedTask[]): { name: string; count: number; isUndone: boolean }[] {
  const kinds = new Map([STILL_THERE, NOT_YET].map((name) => [name, { name, count: 0, isUndone: false }]))
  for (const task of merged) {
    const name = afterwardsLabel(task)
    kinds.set(name, { name, count: (kinds.get(name)?.count ?? 0) + 1, isUndone: isUndone(task) })
  }
  return [...kinds.values()]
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
    return [{ id: name, name, value: value(all), about: '', before: of(before).length > 0 ? value(of(before)) : undefined, tasks: byCost(all), each: cost }]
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
