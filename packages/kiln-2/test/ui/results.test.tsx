import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { afterwardsKinds, amountOf, ceilingOf, changeMeasures, leftOut, otherMeasures, pickTasks, stepKinds, stretchesOf } from '@/lib/results-view'
import { ResultList } from '@/pages/results'
import { resultsOf, workOf, type FinishedTask } from '../../src/results.js'
import type { Afterwards, SteppedIn, TaskRecord } from '../../src/task.js'

const NOW = new Date()
const HOUR = 3_600_000
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * HOUR).toISOString()

let id = 0
function finished(result: TaskRecord['result'], usd: number, more: Partial<Omit<FinishedTask, 'record'>> & { hours?: number; days?: number; steppedIn?: Partial<SteppedIn>; unknownCosts?: number } = {}): FinishedTask {
  const { hours = 1, days = 1, steppedIn, unknownCosts = 0, ...task } = more
  return {
    id: ++id, title: `Task ${id}`, repo: 'me/app', source: 'github', factoryVersion: 'abc', work: workOf({}, { result }), ...task,
    record: {
      result, endedAt: daysAgo(days), usage: { tokens: 1000, usd }, unknownCosts, workMs: HOUR / 2, totalMs: hours * HOUR, yourMs: 0,
      steppedIn: { approvals: 1, questions: 0, help: 0, sentBack: 0, ...steppedIn }, wentBack: 0, rounds: 0, ranWith: { models: [], claudeCode: [], kiln: [] },
    },
  }
}
const valueOf = (measures: ReturnType<typeof changeMeasures>, name: string) => measures.find((measure) => measure.name === name)
const show = (tasks: FinishedTask[]) => {
  vi.stubGlobal('location', { search: '', pathname: '/results' })
  return renderToStaticMarkup(<ResultList all={tasks} />)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the results', () => {
  it('put the cost of the work that came to nothing on the merged changes', () => {
    const tasks = [finished('merged', 2), finished('merged', 4), finished('closed', 3), finished('rejected', 1)]
    expect(resultsOf(tasks)).toMatchObject({ perMerged: { usd: 5 }, usage: { usd: 10 }, lostUsage: { usd: 4 } })
    const cost = valueOf(changeMeasures(tasks), 'Cost of a merged change')!
    expect(cost).toMatchObject({ value: '$5.00', about: '$10.00 in all, for 2 changes that were merged. $4.00 of it went into 2 changes that came to nothing.' })
    expect(cost.tasks.map((task) => cost.each(task))).toEqual(['$4.00', '$3.00', '$2.00', '$1.00'])
    expect(valueOf(changeMeasures(tasks), 'Merged')).toMatchObject({ value: '2 of 4' })
  })

  it("don't count reviews, updates and investigations as changes that weren't merged", () => {
    const pull = { number: 1, author: 'maria', into: 'main' }
    expect(workOf({ pull }, { result: 'cancelled' })).toBe('review')
    expect(workOf({ pull: { ...pull, isUpdate: true } }, { result: 'done' })).toBe('update')
    const tasks = [finished('merged', 1), finished('done', 2), finished('cancelled', 3, { work: 'review' }), finished('done', 4, { work: 'update' })]
    expect(valueOf(changeMeasures(tasks), 'Merged')).toMatchObject({ value: '1 of 1', about: 'Every change that ended was merged.' })
    expect(otherMeasures(tasks).map(({ name, value }) => [name, value])).toEqual([
      ['Reviews of pull requests', '$3.00 for 1'],
      ['Dependency updates', '$4.00 for 1'],
      ['Ended without a pull request, as planned', '$2.00 for 1'],
    ])
  })

  it('count merged work that was undone later, unless that was not its fault', () => {
    const merged = (afterwards?: Afterwards) => {
      const task = finished('merged', 1)
      return { ...task, record: { ...task.record, afterwards } }
    }
    const revert = { how: 'reverted', commit: 'abc', by: 'maria', at: daysAgo(1) } as const
    const tasks = [merged(), merged({ isFinal: true }), merged({ undone: revert, isExcused: true }), merged({ undone: { how: 'rewritten' }, isFinal: true }), merged({ undone: revert }), finished('closed', 1)]
    const undone = valueOf(changeMeasures(tasks), 'Undone later')!
    expect(undone).toMatchObject({ value: '2 of 5', about: expect.stringContaining('1 of them is newer than that') })
    expect(undone.tasks.map(undone.each)).toEqual(['Mostly rewritten', 'Reverted', "Undone, but not Kiln's fault", 'Not 30 days old yet', 'Still there after 30 days'])
    expect(afterwardsKinds(resultsOf(tasks).merged).map(({ count, isUndone }) => [count, isUndone])).toEqual([[1, false], [1, false], [1, false], [1, true], [1, true]])
    expect(show(tasks)).toContain('Mostly rewritten')
  })

  it('leave out what never started, and what failed but may still go on', () => {
    const tasks = [finished('merged', 1), finished('cancelled', 0, { factoryVersion: undefined }), finished('failed', 5)]
    expect(resultsOf(tasks)).toMatchObject({ usage: { usd: 1 }, lost: [] })
    expect(leftOut(tasks)).toEqual(['1 failed task counts once you end it or have it tried again.'])
  })

  it('have the time in the middle, and the changes that needed more than approvals first', () => {
    const tasks = [finished('merged', 1, { hours: 1 }), finished('merged', 1, { hours: 200 }), finished('merged', 1, { hours: 3, steppedIn: { approvals: 0, sentBack: 1 } })]
    const measures = changeMeasures(tasks)
    expect(valueOf(measures, 'From ticket to merge')?.value).toBe('3h 0m')
    const stepped = valueOf(measures, 'You stepped in')!
    expect(stepped).toMatchObject({ value: '1 per change', about: '1 of 3 changes needed more than approvals: an answer, help, or work sent back.' })
    expect(stepped.tasks[0]).toBe(tasks[2])
  })

  it('are for the time, repository and kind that you choose, next to those of the time before', () => {
    const [recent, older, oldest] = [finished('merged', 1, { days: 3 }), finished('merged', 2, { days: 30 }), finished('merged', 3, { days: 100 })]
    const other = finished('merged', 9, { repo: 'me/other', automation: 'bugs' })
    const all = [recent, older, oldest, other]
    expect(pickTasks(all, { weeks: 4, repo: 'me/app' }, NOW)).toEqual({ tasks: [recent], before: [older] })
    expect(pickTasks(all, { kind: 'github/bugs' }, NOW)).toEqual({ tasks: [other], before: [] })
    expect(valueOf(changeMeasures([recent], [older]), 'Cost of a merged change')).toMatchObject({ value: '$1.00', before: '$2.00' })
  })

  it('say that nothing was merged instead of showing a zero', () => {
    const [cost, , , time] = changeMeasures([finished('rejected', 3)])
    expect(cost).toMatchObject({ value: '–', about: 'None was merged, and $3.00 went into them.' })
    expect(time).toMatchObject({ value: '–', about: 'None was merged.' })
  })
})

describe('the charts', () => {
  it('have a column for each day, with every change that the numbers count and no other', () => {
    const lost = finished('rejected', 3, { days: 6 })
    const tasks = [finished('merged', 1, { days: 0 }), finished('merged', 2, { days: 1 }), lost, finished('failed', 9), finished('done', 9)]
    const days = stretchesOf(tasks, 1, NOW)
    expect(days).toHaveLength(7)
    expect(days.map(({ merged }) => merged.length)).toEqual([0, 0, 0, 0, 0, 1, 1])
    expect(days[0]!.lost).toEqual([lost])
    expect(stretchesOf(tasks, 4, NOW)).toHaveLength(28)
  })

  it('put days together when there would be too many, and lose none', () => {
    const tasks = [1, 80, 83].map((days) => finished('merged', 1, { days }))
    expect(stretchesOf(tasks, 12, NOW)).toHaveLength(12)
    for (const age of [3, 40, 300, 2000]) {
      const all = [finished('merged', 1, { days: age }), finished('closed', 1, { days: 0 })]
      const stretches = stretchesOf(all, undefined, NOW)
      expect(stretches.length).toBeLessThanOrEqual(28)
      expect(stretches[0]!.merged.length + stretches[1]!.merged.length).toBe(age === 3 ? 0 : 1)
      expect(stretches.flatMap(({ merged, lost }) => [...merged, ...lost])).toHaveLength(2)
    }
  })

  it('end at a round number', () => {
    expect([0, 0.3, 3, 9.55, 41, 100].map((value) => ceilingOf(value))).toEqual([1, 0.4, 4, 10, 50, 100])
    expect(ceilingOf(0.3, true)).toBe(1)
  })

  it('show tokens when no agent gives a price', () => {
    const tasks = [finished('merged', 1)]
    delete tasks[0]!.record.usage.usd
    const { of, format } = amountOf(tasks)
    expect(format(of(tasks))).toBe('1k')
  })

  it('tell what you planned to do from what you had to do', () => {
    const tasks = [finished('merged', 1, { steppedIn: { approvals: 2, help: 1 } }), finished('rejected', 1, { steppedIn: { sentBack: 3 } })]
    expect(stepKinds(tasks).map(({ count, isPlanned }) => [count, isPlanned])).toEqual([[3, true], [0, false], [1, false], [3, false]])
  })
})

describe('the Results page', () => {
  it('says so when no work has ended yet, or none in the time that you chose', () => {
    expect(show([])).toContain('No work has ended yet')
    expect(show([finished('failed', 1)])).toContain('No work has ended yet')
    const old = show([finished('merged', 1, { days: 5000 })])
    expect(old).toContain('Nothing of this has ended in this time.')
    expect(old).not.toContain('Cost of a merged change')
  })

  it('shows each number, and only the filters that have something to choose', () => {
    const markup = show([finished('merged', 2)])
    expect(markup).toContain('$2.00')
    expect(markup).toContain('From ticket to merge')
    expect(markup).toContain('Came to nothing')
    expect(markup).not.toContain('Repository')
    expect(show([finished('merged', 2), finished('merged', 2, { repo: 'me/other' })])).toContain('Repository')
  })
})
