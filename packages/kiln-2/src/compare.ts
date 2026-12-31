// Which of two factories did better, and whether that may be chance. The page and the server can both use it, so nothing here may need Node.js.
import { isSuccess, MAX_TIMES, type ComparisonNow, type ComparisonRun } from './comparisons.js'
import { hasEnded } from './task.js'

/** One number of both factories, the first one first. */
export interface Measured {
  values: [number, number]
  /** How many runs each of them is made of. */
  counts: [number, number]
  /** Which one did better. Undefined when they are the same. */
  better?: 0 | 1
  /** So big a difference is rare when the factories are equally good. */
  isClear: boolean
  /** How often each task would have to run on each factory to be sure, if the difference stays as it is. Undefined when that is more than Kiln does, or nothing can be said. */
  timesNeeded?: number
}

/** What one task tells. */
export interface TaskScore {
  task: ComparisonNow['tasks'][number]
  /** For each factory: good runs, and those that are judged. */
  good: [number, number]
  judged: [number, number]
  /** What a run cost in the middle, when it is known. */
  usd: [number | undefined, number | undefined]
  /** Every run ended the same way on both, so this task tells nothing about which one is better. */
  always?: 'good' | 'bad'
}

export interface Verdict {
  /** The share of good runs. Undefined when not both have a judged run. */
  success?: Measured
  /** The middle of all runs that ended, also those that failed. */
  usd?: Measured
  ms?: Measured
  /** In a test: the share of runs without the problem. */
  free?: Measured
  tasks: TaskScore[]
  /** The one that is worth taking over. */
  better?: 0 | 1
}

/** A difference this rare counts as no chance. */
const RARE = 0.05
/** As many standard deviations from the middle are as rare. */
const RARE_AWAY = 1.96

export function verdictOf({ tasks, runs, times }: Pick<ComparisonNow, 'tasks' | 'runs' | 'times'>): Verdict {
  const of = (task: number, setup: number) => runs.filter((run) => run.task === task && run.setup === setup)
  const both = <T>(make: (setup: 0 | 1) => T): [T, T] => [make(0), make(1)]
  const scores = tasks.map((task): TaskScore => {
    const judged = both((setup) => of(task.id, setup).flatMap((run) => isSuccess(run) ?? []))
    const all = judged.flat()
    const always = judged[0].length > 0 && judged[1].length > 0 && new Set(all).size === 1 ? (all[0] ? 'good' : 'bad') : undefined
    return {
      task,
      good: [judged[0].filter(Boolean).length, judged[1].filter(Boolean).length],
      judged: [judged[0].length, judged[1].length],
      usd: both((setup) => median(of(task.id, setup).flatMap((run) => costOf(run) ?? []))),
      ...(always ? { always } : {}),
    }
  })
  const free = measureSuccess(tasks.map(({ id }) => {
    const seen = both((setup) => of(id, setup).flatMap(({ judgment }) => (judgment?.state === 'done' && judgment.problem ? [!judgment.problem.cameUp] : [])))
    return { good: [seen[0].filter(Boolean).length, seen[1].filter(Boolean).length], judged: [seen[0].length, seen[1].length] }
  }), times)
  const amounts = (valueOf: (run: ComparisonRun) => number | undefined) => measureAmount(tasks.map(({ id }) => both((setup) => of(id, setup).flatMap((run) => valueOf(run) ?? []))), times)
  const success = measureSuccess(scores, times)
  const usd = amounts(costOf)
  const ms = amounts((run) => (countsAsRun(run) ? run.totalMs : undefined))
  // A cheaper one is only better when it doesn't look worse.
  const better = success?.isClear ? success.better : usd?.isClear && success && (success.better === undefined || success.better === usd.better) ? usd.better : undefined
  return { tasks: scores, ...(success ? { success } : {}), ...(usd ? { usd } : {}), ...(ms ? { ms } : {}), ...(free ? { free } : {}), ...(better !== undefined ? { better } : {}) }
}

/** What a test says about a suggested change: `never` when no run had the problem, so that there was nothing to put right. */
export type TestOutcome = 'none' | 'never' | 'helps' | 'costs' | 'harms' | 'unclear'

export function outcomeOf({ free, success }: Pick<Verdict, 'free' | 'success'>): TestOutcome {
  if (!free) return 'none'
  if (free.values.every((value) => value === 1)) return 'never'
  if (!free.isClear) return 'unclear'
  if (free.better === 0) return 'harms'
  // Work that got worse is a high price, so even a hint of it counts.
  return success?.better === 0 ? 'costs' : 'helps'
}

/** One that you cancelled says nothing. */
const countsAsRun = ({ state }: ComparisonRun) => hasEnded(state) && state !== 'cancelled'
const costOf = (run: ComparisonRun) => (countsAsRun(run) ? run.usage.usd : undefined)

/** Compares how many of all were good on two sides. */
export const compareShares = (good: [number, number], judged: [number, number]): Pick<Measured, 'better' | 'isClear'> => {
  const { better, isClear } = measureSuccess([{ good, judged }], Infinity) ?? { isClear: false }
  return { isClear, ...(better !== undefined ? { better } : {}) }
}

/** Compares only runs of the same task with each other, because some tasks are harder. */
function measureSuccess(scores: Pick<TaskScore, 'good' | 'judged'>[], times: number): Measured | undefined {
  const known = scores.filter(({ judged: [a, b] }) => a > 0 && b > 0)
  if (known.length === 0) return undefined
  const total = (of: (score: Pick<TaskScore, 'good' | 'judged'>) => number) => known.reduce((sum, score) => sum + of(score), 0)
  const counts: [number, number] = [total(({ judged }) => judged[0]), total(({ judged }) => judged[1])]
  const values: [number, number] = [total(({ good }) => good[0]) / counts[0], total(({ good }) => good[1]) / counts[1]]
  // How likely each number of good runs of the first is when it doesn't matter which factory a run was on.
  let chances = [1]
  let usual = 0
  let variance = 0
  for (const { good, judged } of known) {
    const [n, goodOnes] = [judged[0] + judged[1], good[0] + good[1]]
    const next = new Array<number>(chances.length + judged[0]).fill(0)
    for (let k = Math.max(0, goodOnes - judged[1]); k <= Math.min(judged[0], goodOnes); k++) {
      const chance = (choose(goodOnes, k) * choose(n - goodOnes, judged[0] - k)) / choose(n, judged[0])
      for (const [index, before] of chances.entries()) next[index + k]! += before * chance
    }
    chances = next
    usual += (judged[0] * goodOnes) / n
    variance += (judged[0] * judged[1] * goodOnes * (n - goodOnes)) / (n * n * (n - 1))
  }
  const away = total(({ good }) => good[0]) - usual
  const p = chances.reduce((sum, chance, k) => (Math.abs(k - usual) >= Math.abs(away) - 1e-9 ? sum + chance : sum), 0)
  return { values, counts, ...judge(away, p, Math.sqrt(variance), times, true) }
}

/** `amounts` has what the runs of each task took, on both factories. Less is better. */
function measureAmount(amounts: [number[], number[]][], times: number): Measured | undefined {
  const known = amounts.filter(([a, b]) => a.length > 0 && b.length > 0)
  if (known.length === 0) return undefined
  const all = ([0, 1] as const).map((setup) => known.flatMap((task) => task[setup]))
  // Twice as much counts the same for a small task and a big one.
  const logs = known.map(([a, b]) => ({ first: a.length, values: [...a, ...b].map((value) => Math.log(Math.max(value, 1e-6))) }))
  const differenceIn = (values: number[], first: number) => mean(values.slice(0, first)) - mean(values.slice(first))
  const away = logs.reduce((sum, { values, first }) => sum + differenceIn(values, first), 0)
  // The same runs, dealt out at random within each task.
  const random = randomFrom(1)
  let asBig = 0
  let squares = 0
  for (let round = 0; round < ROUNDS; round++) {
    const dealt = logs.reduce((sum, { values, first }) => sum + differenceIn(shuffled(values, random), first), 0)
    if (Math.abs(dealt) >= Math.abs(away) - 1e-9) asBig++
    squares += dealt * dealt
  }
  return { values: [median(all[0]!)!, median(all[1]!)!], counts: [all[0]!.length, all[1]!.length], ...judge(away, (asBig + 1) / (ROUNDS + 1), Math.sqrt(squares / ROUNDS), times, false) }
}

/** `away` is above 0 when the first one has more. */
function judge(away: number, p: number, deviation: number, times: number, isMoreBetter: boolean): Pick<Measured, 'better' | 'isClear' | 'timesNeeded'> {
  if (Math.abs(away) < 1e-9) return { isClear: false }
  const better = away > 0 === isMoreBetter ? 0 : 1
  if (p < RARE) return { better, isClear: true }
  // With more runs, a difference that stays the same stands out by the square root of how many there are.
  const needed = deviation === 0 ? Infinity : Math.max(times + 1, Math.ceil(times * (RARE_AWAY / (Math.abs(away) / deviation)) ** 2))
  return { better, isClear: false, ...(needed <= MAX_TIMES ? { timesNeeded: needed } : {}) }
}

const ROUNDS = 4000

/** The same numbers every time, so that the page doesn't change its mind. */
function randomFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function shuffled(values: number[], random: () => number): number[] {
  const copy = [...values]
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    ;[copy[index], copy[other]] = [copy[other]!, copy[index]!]
  }
  return copy
}

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0
  let result = 1
  for (let index = 1; index <= k; index++) result = (result * (n - k + index)) / index
  return result
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}
