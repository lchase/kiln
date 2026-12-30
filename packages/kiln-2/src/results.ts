// What came of finished work and what it cost. The page and the server both use it, so nothing here may need Node.js.
import type { Task, TaskRecord, Usage } from './task.js'

/** A task that has ended or failed, with what it took. */
export interface FinishedTask extends Pick<Task, 'id' | 'title' | 'repo' | 'source' | 'automation' | 'pullRequest' | 'outcome' | 'factoryVersion'> {
  /** What it was for, as far as that can be told from its end. */
  work: Work
  record: TaskRecord
}

/** `change`: it was to end with a merged pull request. `other`: it ended without one, as the factory says for its kind of work. */
export type Work = 'change' | 'review' | 'update' | 'other'

export function workOf(task: Pick<Task, 'pull'>, { result }: Pick<TaskRecord, 'result'>): Work {
  if (task.pull) return task.pull.isUpdate ? 'update' : 'review'
  return result === 'done' ? 'other' : 'change'
}

/** Whether it says something about how the factory does. One that never started doesn't, and a failed one hasn't come to its end yet. */
export const counts = ({ factoryVersion, record }: FinishedTask): boolean => factoryVersion !== undefined && record.result !== 'failed'

export interface Results {
  changes: FinishedTask[]
  merged: FinishedTask[]
  /** Changes that came to nothing. */
  lost: FinishedTask[]
  /** Of all changes. */
  usage: Usage
  lostUsage: Usage
  /** All of `usage` for each that was merged. Undefined when none was. */
  perMerged?: Usage
  /** How often you did something for a change, on average. Undefined without changes. */
  stepsPerChange?: number
  /** Changes that needed more of you than the approvals that you asked for. */
  needingMore: FinishedTask[]
  /** In the middle of all that were merged. Undefined when none was. */
  timeToMerge?: { totalMs: number; workMs: number; yourMs: number }
  /** Merged ones that were undone later, without those that you said weren't Kiln's fault. */
  undone: FinishedTask[]
  reviews: FinishedTask[]
  updates: FinishedTask[]
  others: FinishedTask[]
}

/** The numbers for these tasks. Leaves out the ones that don't count. */
export function resultsOf(all: FinishedTask[]): Results {
  const tasks = all.filter(counts)
  const of = (work: Work) => tasks.filter((task) => task.work === work)
  const changes = of('change')
  const merged = changes.filter(({ record }) => record.result === 'merged')
  const lost = changes.filter(({ record }) => record.result !== 'merged')
  const usage = usageOf(changes)
  const middle = (value: (record: TaskRecord) => number) => median(merged.map(({ record }) => value(record)))
  return {
    changes,
    merged,
    lost,
    usage,
    lostUsage: usageOf(lost),
    ...(merged.length > 0 ? { perMerged: { tokens: usage.tokens / merged.length, ...(usage.usd !== undefined ? { usd: usage.usd / merged.length } : {}) } } : {}),
    ...(changes.length > 0 ? { stepsPerChange: changes.reduce((sum, task) => sum + stepsOf(task), 0) / changes.length } : {}),
    needingMore: changes.filter((task) => stepsOf(task) > task.record.steppedIn.approvals),
    ...(merged.length > 0 ? { timeToMerge: { totalMs: middle(({ totalMs }) => totalMs), workMs: middle(({ workMs }) => workMs), yourMs: middle(({ yourMs }) => yourMs) } } : {}),
    undone: merged.filter(isUndone),
    reviews: of('review'),
    updates: of('update'),
    others: of('other'),
  }
}

/** Merged work that somebody reverted, or mostly rewrote, within 30 days. */
export const isUndone = ({ record: { afterwards } }: FinishedTask): boolean => afterwards?.undone !== undefined && !afterwards.isExcused

/** How often you did something for it. */
export const stepsOf = ({ record: { steppedIn } }: FinishedTask): number => steppedIn.approvals + steppedIn.questions + steppedIn.help + steppedIn.sentBack

export const usageOf = (tasks: FinishedTask[]): Usage =>
  tasks.reduce<Usage>((sum, { record: { usage } }) => ({ tokens: sum.tokens + usage.tokens, ...(usage.usd === undefined && sum.usd === undefined ? {} : { usd: (sum.usd ?? 0) + (usage.usd ?? 0) }) }), { tokens: 0 })

/** One very long task doesn't move it, as it would an average. */
function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const half = sorted.length / 2
  return Number.isInteger(half) ? (sorted[half - 1]! + sorted[half]!) / 2 : sorted[Math.floor(half)]!
}
