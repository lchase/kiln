// Setbacks that have the same cause, as an agent and you grouped them. The page and the server both use it, so nothing here may need Node.js.
import type { TakenChange } from './effect.js'
import type { ImprovementDetails } from './improvements.js'
import type { ShownSetback, Trouble } from './setbacks.js'
import type { Usage } from './task.js'

export interface Problem {
  id: number
  name: string
  /** What goes wrong, and when, in a sentence or two. */
  description: string
  at: string
  /** You said that nothing is wrong with it. */
  isNone?: { by: string; at: string }
  /** You took something out of these to put it here, or the other way round, so they stay two. */
  apartFrom?: number[]
}

/** One finding of a setback, or a whole setback when it has no more than one. */
export interface Finding {
  /** Stays the same for good. */
  key: string
  setback: ShownSetback
  /** Missing when the finding is the whole setback. */
  trouble?: Trouble
  /** Its part of what the setback cost. */
  usage?: Usage
  waitedMs?: number
}

export interface Placed {
  problem: number
  /** Who put it there by hand. Missing when an agent did. */
  by?: string
}

/**
 * - `often`: it came up in enough different tasks to be more than chance.
 * - `few`: it didn't, so far.
 * - `quiet`: it did, but not lately.
 * - `none`: you said that it is no problem.
 */
export type Standing = 'often' | 'few' | 'quiet' | 'none'

export interface ShownProblem extends Problem {
  standing: Standing
  /** How many setbacks it was in. */
  times: number
  /** The different tasks, the newest first. */
  tasks: { id: number; title: string }[]
  first: string
  last: string
  usage?: Usage
  waitedMs?: number
}

/** The last time that agents grouped. */
export interface Grouping {
  state: 'running' | 'done' | 'failed'
  by: string
  at: string
  endedAt?: string
  /** What an agent was already given since you pressed the button. */
  asked: string[]
  /** What one is at work on now. */
  batch?: { runId: string; keys: string[]; tries: number }
  /** How many it put somewhere. */
  placed: number
  /** How many problems are new. */
  added: number
  usage?: Usage
  /** Why it failed. */
  problem?: string
}

export interface ProblemsNow {
  /** The most expensive first. */
  problems: ShownProblem[]
  /** How many findings belong to none yet. */
  left: number
  /** How many tasks have ended so far. */
  ended: number
  /** The changes to your factory that you took over, the newest first. */
  taken?: TakenChange[]
  grouping?: Omit<Grouping, 'asked' | 'batch'>
  /** Why it doesn't go on right now. */
  waitsFor?: string
}

export interface ProblemDetails {
  problem: ShownProblem
  /** Newest first. */
  findings: (Finding & Pick<Placed, 'by'>)[]
  /** The other ones, by name, to put something there. */
  others: Pick<Problem, 'id' | 'name' | 'isNone'>[]
  /** The newest change to your factory that an agent suggested against it. */
  improvement?: ImprovementDetails
  /** The other ones that you took over against it, the newest first. */
  earlier?: ImprovementDetails[]
}

export const MAX_PROBLEM_NAME = 80
/** With fewer different tasks, it may be chance. */
export const TASKS_FOR_PATTERN = 3
/** One that didn't come up for so long, and in so many tasks, moves out of the way. After a holiday nothing does. */
export const QUIET_AFTER_DAYS = 28
export const QUIET_AFTER_TASKS = 10

const DAY_MS = 24 * 60 * 60_000

/** A review that found three things can be about three problems, so each counts for itself and has its part of the cost. */
export function findingsOf(setback: ShownSetback): Finding[] {
  const key = `${setback.task}/${setback.id}`
  const apart = setback.troubles.filter(({ isLog }) => !isLog).length > 1
  if (!apart) return [{ key, setback, ...partOf(setback, 1) }]
  return setback.troubles.map((trouble, index) => ({ key: `${key}/${index}`, setback, trouble, ...partOf(setback, setback.troubles.length) }))
}

function partOf({ usage, waitedMs }: ShownSetback, parts: number): Pick<Finding, 'usage' | 'waitedMs'> {
  return {
    ...(usage ? { usage: { tokens: usage.tokens / parts, ...(usage.usd !== undefined ? { usd: usage.usd / parts } : {}) } } : {}),
    ...(waitedMs !== undefined ? { waitedMs: waitedMs / parts } : {}),
  }
}

/** Each problem with what belongs to it, the most expensive first. `ends` is when each task ended. Leaves out those of which nothing is in the list any more. */
export function problemsOf(problems: Problem[], findings: Finding[], placed: ReadonlyMap<string, Placed>, ends: string[], now: Date): ShownProblem[] {
  return problems
    .flatMap((problem): ShownProblem[] => {
      const own = findings.filter(({ key }) => placed.get(key)?.problem === problem.id).sort((a, b) => b.setback.at.localeCompare(a.setback.at))
      if (own.length === 0) return []
      const last = own[0]!.setback.at
      const tasks = [...new Map(own.map(({ setback }) => [setback.task, { id: setback.task, title: setback.title }])).values()]
      const isQuiet = now.getTime() - Date.parse(last) > QUIET_AFTER_DAYS * DAY_MS && ends.filter((end) => end > last).length >= QUIET_AFTER_TASKS
      const usages = own.flatMap(({ usage }) => usage ?? [])
      const usd = usages.flatMap((usage) => usage.usd ?? [])
      const waits = own.flatMap(({ waitedMs }) => waitedMs ?? [])
      return [{
        ...problem,
        standing: problem.isNone ? 'none' : tasks.length < TASKS_FOR_PATTERN ? 'few' : isQuiet ? 'quiet' : 'often',
        times: new Set(own.map(({ setback }) => `${setback.task}/${setback.id}`)).size,
        tasks,
        first: own.at(-1)!.setback.at,
        last,
        ...(usages.length > 0 ? { usage: { tokens: Math.round(sum(usages.map(({ tokens }) => tokens))), ...(usd.length > 0 ? { usd: sum(usd) } : {}) } } : {}),
        ...(waits.length > 0 ? { waitedMs: sum(waits) } : {}),
      }]
    })
    .sort((a, b) => (b.usage?.usd ?? 0) - (a.usage?.usd ?? 0) || (b.usage?.tokens ?? 0) - (a.usage?.tokens ?? 0) || b.tasks.length - a.tasks.length || b.last.localeCompare(a.last))
}

const sum = (all: number[]) => all.reduce((total, one) => total + one, 0)
