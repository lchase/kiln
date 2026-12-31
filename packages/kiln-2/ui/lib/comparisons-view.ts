// How comparisons read on the page. No React in here, so tests can call it directly.
import { outcomeOf, type Measured, type TaskScore, type Verdict } from '../../src/compare.js'
import { isOver, isSuccess, runsIn, type ComparisonNow, type ComparisonRun, type Expected } from '../../src/comparisons.js'
import type { Bar, Series } from '@/components/chart'
import { costLabel, factoryLabel, stateLabel, waitLabel, type Tone } from '@/lib/task-view'

export const STATUS: Record<ComparisonNow['status'], { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'live' },
  limited: { label: 'Waiting', tone: 'changes' },
  stopped: { label: 'Stopped', tone: 'human' },
  done: { label: 'Done', tone: 'outline' },
}

export const setupLabel = (setup: ComparisonNow['setups'][number]): string => factoryLabel({ factory: setup })

/** Such as `7 of 30 runs are over`. */
export const progressLabel = (comparison: Pick<ComparisonNow, 'runs' | 'tasks' | 'times'>): string => `${comparison.runs.filter(isOver).length} of ${runsIn(comparison)} runs are over`

/** What became of one run. */
export function runLabel(run: Pick<ComparisonRun, 'state' | 'judgment'>): { label: string; tone: Tone } {
  const { state, judgment } = run
  if (state === 'cancelled') return { label: 'Cancelled', tone: 'outline' }
  const success = isSuccess(run)
  if (success !== undefined) return success ? { label: 'Good', tone: 'pass' } : { label: state === 'failed' ? 'Failed' : 'Not good enough', tone: 'destructive' }
  if (judgment?.state === 'failed') return { label: "Couldn't be judged", tone: 'changes' }
  if (state === 'done') return { label: judgment?.state === 'running' ? 'Being judged' : 'Waits to be judged', tone: judgment?.state === 'running' ? 'live' : 'outline' }
  return { label: stateLabel(state), tone: state === 'running' ? 'live' : 'outline' }
}

/** Such as `about $12.50, with 3h 20m of work`. */
export function expectedLabel({ usd, ms, unknown }: Expected): string {
  const time = ms > 0 ? `, with ${waitLabel(ms)} of work` : ''
  const gaps = unknown === 0 ? '' : unknown === 1 ? '. The cost of 1 task is not known, so it counts as the average of the others' : `. The cost of ${unknown} tasks is not known, so they count as the average of the others`
  return `about ${costLabel({ usd, tokens: 0 })}${time}${gaps}`
}

export const SETUP_NAMES = ['First factory', 'Second factory'] as const
/** In a test of a suggested change. */
export const TEST_NAMES = ['Without the change', 'With the change'] as const
export const namesOf = ({ test }: Pick<ComparisonNow, 'test'>) => (test ? TEST_NAMES : SETUP_NAMES)

const which = (index: 0 | 1, isTest: boolean) => (isTest ? `factory ${index === 0 ? 'without' : 'with'} the change` : index === 0 ? 'first' : 'second')

export interface Measure {
  id: 'success' | 'usd' | 'ms' | 'free'
  name: string
  about: string
  names?: Record<Series, string>
  /** What the better one did, such as `had more good runs`. */
  did: string
  same: string
  format: (value: number) => string
}

export const MEASURES: Measure[] = [
  { id: 'success', name: 'Good runs', about: 'How many of the judged runs could have been merged as they are.', names: { usual: 'Good', notable: 'Failed or not good enough' }, did: 'had more good runs', same: 'Both had as many good runs', format: (value) => `${Math.round(value * 100)}%` },
  { id: 'usd', name: 'Cost of a run', about: 'Half of the runs cost more than this. Failed ones count, and judging them doesn\'t.', did: 'cost less', same: 'Both cost as much', format: (usd) => costLabel({ usd, tokens: 0 }) },
  { id: 'ms', name: 'Time of a run', about: 'Half of the runs took longer than this.', did: 'was faster', same: 'Both took as long', format: waitLabel },
]

/** Comes first in a test. */
export const FREE: Measure = {
  id: 'free', name: 'Runs without the problem', about: "In how many of the judged runs the problem didn't come up, not even on the way.", names: { usual: "Didn't come up", notable: 'Came up' },
  did: 'had the problem in fewer runs', same: 'Both had it as often', format: (value) => `${Math.round(value * 100)}%`,
}

export function barsOf({ id, format }: Measure, { values, counts }: Measured, names: readonly [string, string] = SETUP_NAMES): Bar[] {
  const isShare = id === 'success' || id === 'free'
  return names.map((name, index) => {
    const [value, count] = [values[index]!, counts[index]!]
    const good = Math.round(value * count)
    return { key: name, name, value: isShare ? `${format(value)} (${good} of ${count})` : `${format(value)} (${count === 1 ? '1 run' : `${count} runs`})`, usual: value, notable: isShare ? 1 - value : 0 }
  })
}

/** What a difference is worth, in one or two sentences. */
export function measuredLabel({ did, same }: Measure, { better, isClear, timesNeeded }: Measured, times: number, isTest = false): string {
  if (better === undefined) return `${same}.`
  const what = `The ${which(better, isTest)} ${did}`
  if (isClear) return `${what}. That is hardly chance.`
  const more = timesNeeded === undefined ? 'Even with many more runs it would be hard to tell, so the difference is small or changes from run to run.' : `If it stays like this, ${timesNeeded - times} more ${timesNeeded - times === 1 ? 'run' : 'runs'} of each task on each factory would show it.`
  return `${what}, but that may be chance. ${more}`
}

/** What to make of it all. */
export function verdictLabel({ better, success, usd, tasks }: Verdict, isDone: boolean): string {
  if (!success) return 'Nothing can be said before both factories have a judged run.'
  const [name, other] = better === 0 ? ['first', 'second'] : ['second', 'first']
  const start = isDone ? '' : 'So far: '
  if (better !== undefined && success.isClear) return `${start}The ${name} factory did better.${usd?.isClear && usd.better !== better ? ' It costs more.' : ''}`
  if (better !== undefined) return `${start}The ${name} factory costs less, and its results don't look worse than those of the ${other}.`
  const same = tasks.length > 0 && tasks.every(({ always }) => always) ? ' Every task ended the same way on both, so harder or other tasks would tell more.' : ''
  if (usd?.isClear) return `${start}The ${usd.better === 0 ? 'first' : 'second'} factory costs less, but it can't be said whether its results are as good.${same}`
  return `${start}It can't be said which factory is better.${same}`
}

/** What to make of a test. */
export function testLabel(verdict: Verdict, isDone: boolean): string {
  const start = isDone ? '' : 'So far: '
  switch (outcomeOf(verdict)) {
    case 'none':
      return 'Nothing can be said before both factories have a judged run.'
    case 'never':
      return `${start}The problem didn't come up in any run, with or without the change, so this doesn't show whether the change helps.`
    case 'helps':
      return `${start}The change helps. The problem came up in fewer runs, and the results don't look worse.`
    case 'costs':
      return `${start}The problem came up in fewer runs with the change, but fewer runs were good. Look at those before you take it over.`
    case 'harms':
      return `${start}The change makes it worse. The problem came up in more runs with it.`
    case 'unclear':
      return `${start}This doesn't show whether the change helps. The difference may be chance.`
  }
}

/** The numbers behind it. Undefined before both have a judged run. */
export function testNumbers({ free, success }: Verdict): string | undefined {
  if (!free || !success) return undefined
  const good = ({ values, counts }: Measured, setup: 0 | 1) => Math.round(values[setup] * counts[setup])
  const had = (setup: 0 | 1) => `${free.counts[setup] - good(free, setup)} of ${free.counts[setup]}`
  const fine = (setup: 0 | 1) => `${good(success, setup)} of ${success.counts[setup]}`
  return `The problem came up in ${had(1)} runs with the change, and in ${had(0)} without it. ${fine(1)} runs were good with it, and ${fine(0)} without.`
}

/** How often the problem came up in the runs of one task. Undefined before an agent has looked. */
export function cameUpLabel(runs: Pick<ComparisonRun, 'judgment'>[]): string | undefined {
  const seen = runs.flatMap(({ judgment }) => (judgment?.state === 'done' && judgment.problem ? [judgment.problem] : []))
  return seen.length === 0 ? undefined : `Problem in ${seen.filter(({ cameUp }) => cameUp).length} of ${seen.length}`
}

/** Such as `2 of 3 good`. */
export const scoreLabel = ({ good, judged }: Pick<TaskScore, 'good' | 'judged'>, setup: 0 | 1): string => (judged[setup] === 0 ? 'No judged run yet' : `${good[setup]} of ${judged[setup]} good`)

export const ALWAYS: Record<NonNullable<TaskScore['always']>, string> = {
  good: 'Always good on both, so it says nothing about which one is better',
  bad: 'Never good on either, so it says nothing about which one is better',
}
