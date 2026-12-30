import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { expect as expected, orderOf, whyLimited, type ComparisonNow, type ComparisonRun } from '../../src/comparisons.js'
import { ComparisonList } from '@/components/comparison-list'
import { expectedLabel, measuredLabel, MEASURES, runLabel, verdictLabel } from '@/lib/comparisons-view'
import { ComparedTask, ComparisonView, Preview } from '@/pages/comparisons'

const text = (node: React.ReactNode) => renderToStaticMarkup(node).replaceAll('<!-- -->', '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replaceAll('&#x27;', "'")
const run = (more: Partial<ComparisonRun> = {}): ComparisonRun => ({ id: 1, rerun: 4, task: 1, setup: 0, time: 1, state: 'done', usage: { tokens: 1, usd: 2 }, questions: 0, ...more })
const good = { state: 'done' as const, isGood: true, reason: 'It works.', at: '2026-12-30T00:00:00.000Z' }
const comparison = (more: Partial<ComparisonNow> = {}): ComparisonNow => ({
  id: 1, set: { id: 2, name: 'Small fixes' }, tasks: [{ id: 1, title: 'Export', repo: 'me/app', start: 'a' }], times: 2, limits: { weekly: 0.5 }, createdAt: '2026-12-30T00:00:00.000Z',
  setups: [{ version: 'aaaaaaaaaa', folder: '/f/opus' }, { version: 'bbbbbbbbbb', folder: '/f/sonnet' }], changes: [{ text: 'Review: sonnet instead of opus' }], runs: [], status: 'running', spent: { tokens: 0 }, ...more,
})

describe('a comparison', () => {
  it('starts with one task on both, then does everything once, and so on', () => {
    const order = orderOf({ tasks: [{ id: 5 }, { id: 6 }] as never, times: 2 }).map(({ task, setup, time }) => `${task}${'ab'[setup]}${time}`)
    expect(order).toEqual(['5a1', '5b1', '6a1', '6b1', '5a2', '5b2', '6a2', '6b2'])
  })

  it('counts a task without a known cost as the average', () => {
    expect(expected([{ usd: 1, ms: 100 }, { usd: 3, ms: 300 }, {}], 2)).toEqual({ runs: 6, usd: 12, ms: 1200, unknown: 1 })
    expect(expected([{}, { ms: 5 }], 2)).toBeUndefined()
    expect(expectedLabel({ runs: 6, usd: 12, ms: 0, unknown: 1 })).toBe('about $12.00. The cost of 1 task is not known, so it counts as the average of the others')
  })

  it('knows which limit is in the way', () => {
    const weekly = (used: number) => ({ windows: [{ limit: 'weekly' as const, used, resetsAt: '' }] })
    expect(whyLimited({ weekly: 0.5 }, { windows: [] }, 100)).toBeUndefined()
    expect(whyLimited({ weekly: 0.5 }, weekly(0.49), 0)).toBeUndefined()
    expect(whyLimited({ weekly: 0.5 }, weekly(0.5), 0)).toContain('50% of your weekly Claude limit is used')
    expect(whyLimited({ weekly: 0.5, usdPerDay: 5 }, weekly(0), 5)).toBe('It cost $5.00 today, and it stops at $5.00 a day')
    expect(whyLimited({ weekly: 1 }, { windows: [], pause: { limit: '5-hour', until: '' } }, 0)).toBe("Claude's 5-hour limit is used up")
  })

  it('names what became of a run', () => {
    expect(runLabel(run({ judgment: good })).label).toBe('Good')
    expect(runLabel(run({ judgment: { ...good, isGood: false } })).label).toBe('Not good enough')
    expect(runLabel(run({ state: 'failed' })).label).toBe('Failed')
    expect(runLabel(run()).label).toBe('Waits to be judged')
    expect(runLabel(run({ judgment: { state: 'failed', reason: 'x' } })).label).toBe("Couldn't be judged")
  })

  it('shows every task on both factories, and what is still to come', () => {
    const page = text(<ComparisonView comparison={comparison({ runs: [run({ judgment: good }), run({ rerun: 5, setup: 1, state: 'failed', reason: 'The checks failed.' })], left: { runs: 2, usd: 4, ms: 0, unknown: 0 } })} />)
    expect(page).toContain('2 of 4 runs are over')
    expect(page).toContain('Review: sonnet instead of opus')
    expect(page).toContain('First factory 1 of 1 good $2.00 a run')
    expect(page).toContain('Second factory 0 of 1 good $2.00 a run')
    expect(page).toContain("So far: It can't be said which factory is better.")
    expect(page).toContain('The first had more good runs, but that may be chance.')
    expect(page).toContain('still to come: about $4.00')
    expect(text(<ComparisonView comparison={comparison({ status: 'done' })} />)).not.toMatch(/Stop|Change the limits|Which one did better/)
    expect(text(<ComparisonView comparison={comparison({ status: 'stopped', stopped: { at: '', reason: 'The first run failed.' } })} />)).toContain('Stopped before the others start The first run failed.')
    expect(text(<ComparisonView comparison={comparison({ status: 'limited', waitsFor: 'It is full' })} />)).toContain('It is full. It goes on by itself')
  })

  it('says before the start what differs and what it will cost', () => {
    const page = text(<Preview preview={{ setups: comparison().setups, changes: comparison().changes, files: [], once: { runs: 10, usd: 20, ms: 0, unknown: 0 } }} tasks={5} onStart={() => Promise.resolve()} />)
    expect(page).toContain('Review: sonnet instead of opus')
    expect(page).toContain('That is 30 runs. They will probably take about $60.00.')
  })

  it('is in a list by what differs', () => {
    expect(renderToStaticMarkup(<ComparisonList comparisons={[]} />)).toBe('')
    expect(text(<ComparisonList comparisons={[comparison()]} />)).toContain('Review: sonnet instead of opus')
  })

  it('shows all runs of one task on both sides', () => {
    const runs = [run({ judgment: good }), run({ rerun: 5, setup: 1, state: 'failed', reason: 'The checks failed.' })]
    const page = text(<ComparedTask comparison={comparison({ runs })} task={comparison().tasks[0]!} />)
    expect(page).toContain('Run 1 Good $2.00 It works. 1 run is still to come What run 1 changed')
    expect(page).toContain('Run 1 Failed $2.00 The checks failed.')
  })

  it('says what a difference is worth', () => {
    const [success] = MEASURES
    const measured = { values: [1, 0.5] as [number, number], counts: [4, 4] as [number, number], better: 0 as const }
    expect(measuredLabel(success!, { ...measured, isClear: true }, 3)).toBe('The first had more good runs. That is hardly chance.')
    expect(measuredLabel(success!, { ...measured, isClear: false, timesNeeded: 5 }, 3)).toContain('2 more runs of each task on each factory would show it')
    expect(measuredLabel(success!, { ...measured, isClear: false }, 3)).toContain('Even with many more runs')
    expect(verdictLabel({ tasks: [], success: { ...measured, isClear: true }, usd: { ...measured, better: 1, isClear: true }, better: 0 }, true)).toBe('The first factory did better. It costs more.')
    expect(verdictLabel({ tasks: [], success: { ...measured, isClear: false }, usd: { ...measured, better: 1, isClear: true } }, true)).toBe("The second factory costs less, but it can't be said whether its results are as good.")
  })
})
