import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { verdictOf } from '../../src/compare.js'
import { expect as expected, orderOf, whyLimited, type ComparisonNow, type ComparisonRun } from '../../src/comparisons.js'
import { ComparisonList } from '@/components/comparison-list'
import { expectedLabel, measuredLabel, MEASURES, runLabel, testLabel, testNumbers, verdictLabel } from '@/lib/comparisons-view'
import { TestForm } from '@/pages/test-suggestion'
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

  describe('that tests a suggested change', () => {
    const test = { improvement: 1, problem: { id: 7, name: 'Empty lists', description: '' }, had: [1] }
    const seen = (setup: 0 | 1, cameUp: boolean, isGood = true) => run({ setup, judgment: { ...good, isGood, problem: { cameUp, reason: 'I looked.' } } })
    const many = (without: ComparisonRun, withIt: ComparisonRun) => comparison({ test, times: 8, status: 'done', runs: [...Array<ComparisonRun>(8).fill(without), ...Array<ComparisonRun>(8).fill(withIt)] })
    const label = (one: ComparisonNow) => testLabel(verdictOf(one), true)

    it('says whether the change helps, and plainly when that is not shown', () => {
      expect(label(many(seen(0, true), seen(1, false)))).toContain('The change helps.')
      expect(label(many(seen(0, true), seen(1, false, false)))).toContain('fewer runs were good')
      expect(label(many(seen(0, false), seen(1, true)))).toContain('makes it worse')
      expect(label(many(seen(0, false), seen(1, false)))).toContain("didn't come up in any run")
      expect(label(many(seen(0, true), seen(1, true)))).toContain("doesn't show whether")
      expect(label(comparison({ test, runs: [seen(0, true), seen(1, false)] }))).toContain('may be chance')
      expect(label(comparison({ test }))).toContain('Nothing can be said')
    })

    it('counts how often the problem came up', () => {
      const page = text(<ComparisonView comparison={many(seen(0, true), seen(1, false))} />)
      expect(page).toContain('Runs without the problem')
      expect(page).toContain('The factory with the change had the problem in fewer runs. That is hardly chance.')
      expect(page).toContain('Without the change Problem in 8 of 8 8 of 8 good')
      expect(page).toContain('With the change Problem in 0 of 8 8 of 8 good')
      expect(testNumbers(verdictOf(many(seen(0, true), seen(1, false))))).toBe('The problem came up in 0 of 8 runs with the change, and in 8 of 8 without it. 8 of 8 runs were good with it, and 8 of 8 without.')
      expect(page).toContain('Decide about it')
      expect(page).not.toContain('Use this factory')
      expect(page).toContain('Had the problem when it was yours')
      expect(page).not.toMatch(/First factory|Second factory/)
    })

    it('shows the picked tasks and the estimate, and what is missing', () => {
      const task = (id: number, more = {}) => ({ id, title: `Task ${id}`, repo: 'me/app', endedAt: '2026-12-30T00:00:00.000Z', setbacks: 1, usd: 2, ms: 0, isPicked: true as const, ...more })
      const plan = { improvement: { id: 1, version: 'v' }, problem: test.problem, had: [task(1), task(2, { isKnown: true })], fine: [task(3), task(4), task(5), { ...task(6), isPicked: undefined }] }
      const page = text(<TestForm plan={plan} />)
      expect(page).toContain('it lacks 1 more finished task with the problem.')
      expect(page).toContain('(2 of 2 picked)')
      expect(page).toContain('(3 of 4 picked)')
      // Five tasks, twice on both, at $2 each.
      expect(page).toContain('That is 20 runs. They will probably take about $40.00.')
      expect(text(<TestForm plan={{ ...plan, had: [] }} />)).toContain('No task to test it on yet')
    })
  })
})
