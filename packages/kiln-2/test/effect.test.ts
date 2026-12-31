import { describe, expect, it } from 'vitest'
import { effectOf, takenChanges, type Work } from '../src/effect.js'
import type { Improvement, Taken } from '../src/improvements.js'
import type { FinishedTask } from '../src/results.js'

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()
const taken = (n: number, more: Partial<Taken> = {}): Taken => ({ what: 'taken', by: 'me', at: day(n), before: 'a', after: 'b', ...more })

/** One task a day. `x` had the problem, `?` had something that isn't grouped yet, and `.` neither. */
function work(line: string, more: (task: FinishedTask) => FinishedTask = (task) => task): Work {
  const marks = [...line]
  const tasks = marks.map((_, index) => more({ id: index + 1, title: 'T', repo: 'me/app', source: 'github', factoryVersion: 'v', work: 'change', record: { result: 'merged' } } as FinishedTask))
  return {
    tasks,
    starts: new Map(tasks.map(({ id }) => [id, day(id)])),
    findings: marks.flatMap((mark, index) => (mark === '.' ? [] : [{ key: `${index + 1}/a`, setback: { task: index + 1 } as never }])),
    placed: new Map(marks.flatMap((mark, index) => (mark === 'x' ? [[`${index + 1}/a`, { problem: 1 }] as const] : []))),
  }
}

describe('whether a change helped', () => {
  it('counts the tasks before and since', () => {
    expect(effectOf(1, taken(9), work('xx.xxx.x........'))).toEqual({ before: { had: 6, tasks: 8 }, after: { had: 0, tasks: 8 }, better: 'after', isClear: true, ungrouped: 0 })
    expect(effectOf(1, taken(9), work('x.......xxxxxxxx'))).toMatchObject({ better: 'before', isClear: true })
  })

  it('calls nothing better that may be chance', () => {
    expect(effectOf(1, taken(4), work('x.x..'))).toMatchObject({ before: { had: 2, tasks: 3 }, after: { had: 0, tasks: 2 }, isClear: false })
    expect(effectOf(1, taken(9), work('xxx'))).toMatchObject({ after: { tasks: 0 }, isClear: false })
  })

  it('leaves out what nobody knows yet', () => {
    expect(effectOf(1, taken(4), work('x?x.??x'))).toMatchObject({ before: { had: 2, tasks: 2 }, after: { had: 1, tasks: 2 }, ungrouped: 2 })
  })

  it('compares only the kinds of work that have the problem', () => {
    const { before, after } = effectOf(1, taken(4), work('xx.x..', (task) => (task.id % 3 === 0 ? { ...task, source: 'update' } : task)))
    expect([before.tasks, after.tasks]).toEqual([2, 2])
    expect(effectOf(1, taken(4), work('xx.x..', (task) => (task.id === 5 ? { ...task, record: { ...task.record, result: 'failed' } } : task))).after.tasks).toBe(2)
  })

  it('ends when you take it out, or take over another one', () => {
    expect(effectOf(1, taken(3, { out: { by: 'me', at: day(5) } }), work('x.xxxxx')).after.tasks).toBe(2)
    const one = (id: number, decision?: Improvement['decision']) => ({ id, problem: 1, state: 'ready', decision }) as Improvement
    const all = takenChanges([one(1, taken(3)), one(2), one(3, taken(6))], [{ id: 1, name: 'Empty', description: '', at: day(1) }], () => work('x.xxxx.'))
    expect(all.map(({ improvement, effect }) => [improvement, effect.after.tasks])).toEqual([[3, 2], [1, 3]])
    expect(takenChanges([one(2)], [], () => { throw new Error('not needed') })).toEqual([])
  })
})
