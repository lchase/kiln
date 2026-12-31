// Whether a change that you took over helped in your own tasks. The page and the server both use it, so nothing here may need Node.js.
import { compareShares } from './compare.js'
import type { Improvement, Taken } from './improvements.js'
import type { Finding, Placed, Problem } from './problems.js'
import { counts, type FinishedTask } from './results.js'
import type { ChangedFile } from './task.js'

/** How many tasks had the problem. */
export interface Share {
  had: number
  tasks: number
}

export interface Effect {
  /** The newest tasks that started before you took it over. */
  before: Share
  /** Those that started since, until you took it out again or took over another change against the same problem. */
  after: Share
  /** The side on which it came up less often. */
  better?: 'before' | 'after'
  /** That is hardly chance. */
  isClear: boolean
  /** Tasks since then of which nobody knows yet, because what went wrong in them isn't grouped. */
  ungrouped: number
}

/** One that you took over, with what came of it. */
export interface TakenChange {
  improvement: number
  problem: Pick<Problem, 'id' | 'name'>
  why?: string
  taken: Taken
  effect: Effect
}

/** What taking it out again would change in your factory as it is now, or why that can't be done. */
export type Undo = { from: string; to: string; files: ChangedFile[] } | { misfit: string }

/** Older tasks ran on a factory that was too different. */
export const TASKS_BEFORE = 50

export interface Work {
  tasks: FinishedTask[]
  /** When each task started. */
  starts: ReadonlyMap<number, string>
  findings: Finding[]
  placed: ReadonlyMap<string, Placed>
}

const kindOf = ({ source, automation }: Pick<FinishedTask, 'source' | 'automation'>) => `${source} ${automation ?? ''}`

/** `until` is when another change against the same problem took its place. */
export function effectOf(problem: number, { at, out }: Taken, { tasks, starts, findings, placed }: Work, until?: string): Effect {
  const withIt = new Set(findings.flatMap(({ key, setback }) => (placed.get(key)?.problem === problem ? [setback.task] : [])))
  const open = new Set(findings.flatMap(({ key, setback }) => (placed.has(key) ? [] : [setback.task])))
  // A review of somebody else's pull request can't have the problems of a build, for example.
  const kinds = new Set(tasks.filter(({ id }) => withIt.has(id)).map(kindOf))
  const own = tasks
    .filter((task) => counts(task) && kinds.has(kindOf(task)))
    .flatMap(({ id }) => (starts.has(id) ? [{ id, start: starts.get(id)! }] : []))
    .sort((a, b) => b.start.localeCompare(a.start))
  const end = [out?.at, until].filter((time) => time !== undefined).sort()[0]
  const since = own.filter(({ start }) => start >= at && (end === undefined || start < end))
  const isKnown = ({ id }: { id: number }) => withIt.has(id) || !open.has(id)
  const share = (some: { id: number }[]): Share => ({ had: some.filter(({ id }) => withIt.has(id)).length, tasks: some.length })
  const before = share(own.filter((task) => task.start < at && isKnown(task)).slice(0, TASKS_BEFORE))
  const after = share(since.filter(isKnown))
  const { better, isClear } = compareShares([before.tasks - before.had, after.tasks - after.had], [before.tasks, after.tasks])
  return { before, after, isClear, ungrouped: since.filter((task) => !isKnown(task)).length, ...(better !== undefined ? { better: better === 0 ? 'before' : 'after' } : {}) }
}

/** All that you took over, the newest first. */
export function takenChanges(improvements: Improvement[], problems: Problem[], work: () => Work): TakenChange[] {
  const taken = improvements.flatMap((one) => (one.decision?.what === 'taken' ? [{ ...one, taken: one.decision }] : [])).sort((a, b) => b.taken.at.localeCompare(a.taken.at))
  if (taken.length === 0) return []
  const all = work()
  return taken.flatMap(({ id, problem: of, why, taken: decision }) => {
    const problem = problems.find((one) => one.id === of)
    const next = taken.findLast((one) => one.problem === of && one.taken.at > decision.at)
    return problem ? [{ improvement: id, problem: { id: of, name: problem.name }, ...(why !== undefined ? { why } : {}), taken: decision, effect: effectOf(of, decision, all, next?.taken.at) }] : []
  })
}
