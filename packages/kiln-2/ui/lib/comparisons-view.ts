// How comparisons read on the page. No React in here, so tests can call it directly.
import { isOver, isSuccess, runsIn, type ComparisonNow, type ComparisonRun, type Expected } from '../../src/comparisons.js'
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
