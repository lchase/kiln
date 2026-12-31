// Two factories that did the same past tasks. The page and the server both use it, so nothing here may need Node.js.
import type { FactoryChange } from './factory/changes.js'
import type { PastTask, RerunSummary } from './past-tasks.js'
import type { Problem } from './problems.js'
import { hasEnded, type ChangedFile, type PlanLimits, type Usage } from './task.js'

/** One of the two factories, as it was when the comparison was made. */
export interface Setup {
  version: string
  /** The folder that it was read from. */
  folder: string
}

export interface Comparison {
  id: number
  set: { id: number; name: string }
  /** As they were in the set. A later change to the set doesn't matter. */
  tasks: PastTask[]
  setups: [Setup, Setup]
  /** How often each task runs on each of them. */
  times: number
  limits: ComparisonLimits
  createdAt: string
  /** It tests a change that an agent suggested against a problem. The first factory is without it, the second one with it. */
  test?: TestOf
  /** Nothing new starts until you say so. */
  stopped?: { at: string; /** Missing when it was you. */ reason?: string }
  /** You went on although one of the first runs failed. */
  isTrusted?: true
  /** When the last run was judged. */
  endedAt?: string
}

export interface TestOf {
  improvement: number
  problem: Pick<Problem, 'id' | 'name' | 'description'>
  /** Those of the tasks that had the problem. */
  had: number[]
}

export interface ComparisonLimits {
  /** Nothing new starts once this share of your weekly Claude limit is used, from 0 to 1. */
  weekly: number
  /** What it may cost on one day. */
  usdPerDay?: number
}

/** Which run of a comparison a rerun is. */
export interface RunOf {
  id: number
  setup: 0 | 1
  /** 1 for the first time. */
  time: number
}

/** What is known about the result of a run. */
export type Judgment =
  | { state: 'running'; runId: string; /** In a test: of the agent that looks for the problem. */ problemRunId?: string; tries: number }
  /** A limit of your Claude plan was in the way. */
  | { state: 'waiting'; tries: number }
  | { state: 'failed'; reason: string }
  | { state: 'done'; isGood: boolean; reason: string; /** Kiln saw it without an agent. */ byKiln?: true; at: string; usage?: Usage; problem?: ProblemSeen }

/** In a test: whether the problem came up in a run, as an agent sees it that doesn't know which factory it was. */
export interface ProblemSeen {
  cameUp: boolean
  reason: string
}

export interface ComparisonRun extends RunOf {
  /** The number of the rerun. */
  rerun: number
  /** The past task. */
  task: number
  state: RerunSummary['state']
  reason?: string
  usage: Usage
  /** Only once it has ended. */
  totalMs?: number
  questions: number
  judgment?: Judgment
}

/** With what is known now. */
export interface ComparisonNow extends Omit<Comparison, 'tasks'> {
  tasks: Pick<PastTask, 'id' | 'title' | 'repo' | 'start'>[]
  /** How the second differs from the first. */
  changes: FactoryChange[]
  runs: ComparisonRun[]
  status: 'running' | 'limited' | 'stopped' | 'done'
  /** Why nothing new starts, when a limit is in the way. */
  waitsFor?: string
  /** Of all runs and of judging them. */
  spent: Usage
  /** What is probably still to come. Missing when nothing is known about it. */
  left?: Expected
}

/** What something will probably take, from what the same tasks took before. */
export interface Expected {
  runs: number
  usd: number
  /** Added up, although several can run at a time. */
  ms: number
  /** For how many tasks no cost is known. They count as the average of the others. */
  unknown: number
}

/** What you see before a comparison starts. */
export interface ComparisonPreview {
  setups: [Setup, Setup]
  changes: FactoryChange[]
  files: ChangedFile[]
  /** For each task once on both. */
  once?: Expected
}

/** What it means to take one of the two factories over. */
export interface TakeOver {
  setup: Setup
  /** Your factory folder, and the version of what is in it now. */
  yours: Setup
  /** Empty when yours is like that already. */
  changes: FactoryChange[]
  files: ChangedFile[]
}

/** What one task took, as far as it is known. */
export interface Took {
  usd?: number
  ms?: number
}

export const MAX_TIMES = 10
export const DEFAULT_LIMITS: ComparisonLimits = { weekly: 0.5 }

export const runsIn = ({ tasks, times }: Pick<Comparison, 'times'> & { tasks: unknown[] }): number => tasks.length * times * 2

/** All runs in the order in which they start: the first task once on both, so that a mistake shows early, then everything once, and so on. */
export function orderOf({ tasks, times }: Pick<Comparison, 'tasks' | 'times'>): (Omit<RunOf, 'id'> & { task: number })[] {
  return Array.from({ length: times }, (_, index) => tasks.flatMap(({ id }) => ([0, 1] as const).map((setup) => ({ task: id, setup, time: index + 1 })))).flat()
}

/** Undefined when nothing is known about any of them. */
export function expect(tasks: Took[], runsOfEach: number): Expected | undefined {
  const average = (values: (number | undefined)[]) => {
    const known = values.filter((value) => value !== undefined)
    return known.length === 0 ? undefined : known.reduce((sum, value) => sum + value, 0) / known.length
  }
  const usd = average(tasks.map((task) => task.usd))
  if (usd === undefined) return undefined
  const runs = tasks.length * runsOfEach
  return { runs, usd: usd * runs, ms: (average(tasks.map((task) => task.ms)) ?? 0) * runs, unknown: tasks.filter((task) => task.usd === undefined).length }
}

/** Why nothing new may start now. Undefined when something may. */
export function whyLimited({ weekly, usdPerDay }: ComparisonLimits, { windows, pause }: PlanLimits, spentToday: number): string | undefined {
  if (pause) return `Claude's ${pause.limit ? `${pause.limit} limit` : 'usage limit'} is used up`
  const used = windows.find(({ limit }) => limit === 'weekly')?.used ?? 0
  if (used >= weekly) return `${Math.round(used * 100)}% of your weekly Claude limit is used, and it stops at ${Math.round(weekly * 100)}%`
  if (usdPerDay !== undefined && spentToday >= usdPerDay) return `It cost $${spentToday.toFixed(2)} today, and it stops at $${usdPerDay.toFixed(2)} a day`
  return undefined
}

/** Whether the run did what the ticket asked. Undefined as long as nobody can say, or it doesn't count because you cancelled it. */
export function isSuccess({ state, judgment }: Pick<ComparisonRun, 'state' | 'judgment'>): boolean | undefined {
  if (state === 'failed') return false
  return judgment?.state === 'done' ? judgment.isGood : undefined
}

/** Nothing more happens to it. */
export const isOver = ({ state, judgment }: Pick<ComparisonRun, 'state' | 'judgment'>): boolean => hasEnded(state) && (state !== 'done' || judgment?.state === 'done' || judgment?.state === 'failed')
