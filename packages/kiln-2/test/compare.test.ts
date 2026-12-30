import { describe, expect, it } from 'vitest'
import { verdictOf } from '../src/compare.js'
import type { ComparisonRun } from '../src/comparisons.js'

/** For each task, the good and all runs on the first and on the second factory. */
function runs(tasks: [number, number, number, number][], usd: (setup: number, index: number, task: number) => number | undefined = () => 1): ComparisonRun[] {
  return tasks.flatMap(([goodA, allA, goodB, allB], task) =>
    ([[0, goodA, allA], [1, goodB, allB]] as const).flatMap(([setup, good, all]) =>
      Array.from({ length: all }, (_, index): ComparisonRun => ({
        id: 1, rerun: task * 100 + setup * 10 + index, task, setup, time: index + 1, state: 'done', totalMs: 60_000, questions: 0, usage: { tokens: 1, usd: usd(setup, index, task) },
        judgment: { state: 'done', isGood: index < good, reason: 'x', at: '' },
      })),
    ),
  )
}
const verdict = (all: ComparisonRun[], times = 3) => verdictOf({ runs: all, times, tasks: [...new Set(all.map(({ task }) => task))].map((id) => ({ id, title: 'x', repo: 'r', start: 's' })) })

describe('which factory did better', () => {
  it('says that a small difference may be chance, and how many more runs would show it', () => {
    const { success, better } = verdict(runs([[3, 3, 2, 3], [2, 3, 2, 3], [3, 3, 3, 3], [2, 3, 1, 3], [3, 3, 2, 3]]))
    expect(success).toMatchObject({ better: 0, isClear: false, counts: [15, 15] })
    expect(success!.timesNeeded).toBeGreaterThan(3)
    expect(better).toBeUndefined()
  })

  it('knows a clear one', () => {
    const { success, better } = verdict(runs([[0, 3, 3, 3], [1, 3, 3, 3], [0, 3, 2, 3]]))
    expect(success).toMatchObject({ better: 1, isClear: true })
    expect(better).toBe(1)
  })

  it('has the chance of a hand-made example right', () => {
    // 3 of 3 against 0 of 3 has a chance of 2 in 20, and 4 of 4 against 0 of 4 one of 2 in 70.
    expect(verdict(runs([[3, 3, 0, 3]])).success).toMatchObject({ isClear: false })
    expect(verdict(runs([[4, 4, 0, 4]]), 4).success).toMatchObject({ isClear: true })
  })

  it('compares only runs of the same task, because some are harder', () => {
    // The first did the easy task more often, so it only looks better in total.
    const { success } = verdict(runs([[6, 6, 1, 1], [0, 1, 0, 6]]))
    expect(success!.values[0]).toBeGreaterThan(success!.values[1])
    expect(success).toMatchObject({ isClear: false })
    expect(success!.better).toBeUndefined()
  })

  it('marks the tasks that end the same way on both', () => {
    const { tasks, success } = verdict(runs([[3, 3, 3, 3], [0, 3, 0, 3], [1, 3, 3, 3]]))
    expect(tasks.map(({ always }) => always)).toEqual(['good', 'bad', undefined])
    expect(tasks[2]).toMatchObject({ good: [1, 3], judged: [3, 3] })
    expect(success!.counts).toEqual([9, 9])
  })

  it('prefers the cheaper one only when its results do not look worse', () => {
    const cheaper = (setup: number, index: number) => (setup === 0 ? 4 : 1) + index / 10
    const same = verdict(runs([[3, 3, 3, 3], [3, 3, 3, 3]], cheaper))
    expect(same.usd).toMatchObject({ better: 1, isClear: true })
    expect(same.usd!.values[1]).toBeCloseTo(1.1)
    expect(same.better).toBe(1)
    expect(verdict(runs([[3, 3, 3, 3], [3, 3, 2, 3]], cheaper)).better).toBeUndefined()
  })

  it('leaves out what you cancelled and what costs nobody knows, and says nothing without runs on both', () => {
    const all = runs([[2, 2, 2, 2]], (setup, index) => (index === 0 ? undefined : setup + 1))
    all[1] = { ...all[1]!, state: 'cancelled', judgment: undefined }
    const { usd, success } = verdict(all)
    expect(usd).toBeUndefined()
    expect(success!.counts).toEqual([1, 2])
    expect(verdict(runs([[2, 2, 0, 0]]))).toEqual({ tasks: [expect.objectContaining({ judged: [2, 0] })] })
  })

  it('gives the same answer every time', () => {
    const some = runs([[2, 3, 1, 3], [1, 3, 2, 3]], (setup, index, task) => 1 + ((setup * 3 + index * 7 + task) % 5))
    expect(verdict(some)).toEqual(verdict(some))
  })
})
