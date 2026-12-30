import { describe, expect, it } from 'vitest'
import { outcomeOf, recordOf } from '../src/record.js'
import type { HistoryEntry, Task, TaskState } from '../src/task.js'

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
const minutes = (count: number) => count * 60_000

/** A history with one entry for each `[minute, entry]`. `state` entries only say `to`. */
function historyOf(...entries: [number, Record<string, unknown> & { type: string }][]): HistoryEntry[] {
  let state = 'queued'
  return entries.map(([minute, entry], index) => {
    const from = state
    if (entry.type === 'state') state = String(entry.to)
    return { from, ...entry, at: at(minute), position: index + 1, taskId: 1 }
  }) as unknown as HistoryEntry[]
}
const to = (state: TaskState) => ({ type: 'state', to: state })
const taskIn = (state: TaskState, more: Partial<Task> = {}) => ({ id: 1, state, baseCommit: 'base', ...more }) as Task
const agent = { models: ['opus'], claudeCode: '2.1.0' }
const start = (visit: string, more = {}) => ({ type: 'visit.started', visit, versions: { kiln: '1.0.0', yak: '1' }, ...more })
const finish = (visit: string, usd?: number) => ({ type: 'visit.finished', visit, output: {}, agent, usage: { tokens: 10, usd } })

describe('recordOf', () => {
  it('has the times, the cost and how often you stepped in of a merged task', () => {
    const history = historyOf(
      [0, { type: 'added' }],
      [1, to('running')],
      [1, start('plan#1')],
      [3, { type: 'question.asked', visit: 'plan#1', question: 'Which?', options: [], agent, usage: { tokens: 1, usd: 0.1 } }],
      [3, to('waiting')],
      [13, { type: 'question.answered', visit: 'plan#1', answer: 'This', by: 'me' }],
      [13, to('queued')],
      [13, to('running')],
      [13, start('plan#2')],
      [14, finish('plan#2', 0.2)],
      [14, to('waiting')],
      [15, { type: 'approval.answered', visit: 'plan#2/ok', answer: 'revise', by: 'me' }],
      [15, to('running')],
      [15, start('plan#3', { because: 'Too long' })],
      [16, { ...finish('plan#3', 0.2), agent: { models: ['sonnet'], claudeCode: '2.1.0' } }],
      [16, to('waiting')],
      [18, { type: 'approval.answered', visit: 'plan#3/ok', answer: 'approve', by: 'me' }],
      [18, to('queued')],
      [20, { type: 'pull_request.opened', url: 'x/pull/1', draft: false }],
      [20, to('in_review')],
      [25, { type: 'pull_request.checked', commit: 'base', checks: [{ name: 'test', result: 'passed' }] }],
      [30, { type: 'pull_request.reviewed', id: 1, by: 'maria', verdict: 'approved', text: '', url: '' }],
      [37, { type: 'pull_request.merged' }],
      [37, to('done')],
    )
    const record = recordOf(taskIn('done', { pullRequest: 'x/pull/1' }), history)
    expect(record).toEqual({
      result: 'merged',
      endedAt: at(37),
      usage: { tokens: 21, usd: 0.5 },
      unknownCosts: 0,
      workMs: minutes(4),
      totalMs: minutes(37),
      // The question, both approvals, and from the review to the merge. GitHub's checks and maria were others.
      yourMs: minutes(10 + 1 + 2 + 7),
      steppedIn: { approvals: 1, questions: 1, help: 0, sentBack: 1 },
      wentBack: 1,
      rounds: 0,
      ranWith: { models: ['opus', 'sonnet'], claudeCode: ['2.1.0'], kiln: ['1.0.0'] },
    })
  })

  it('counts the work of a stopped agent, and says that its cost is not known', () => {
    const history = historyOf([0, { type: 'added' }], [1, to('running')], [1, start('build#1')], [6, to('cancelled')])
    expect(recordOf(taskIn('cancelled'), history)).toMatchObject({ result: 'cancelled', usage: { tokens: 0 }, unknownCosts: 1, workMs: minutes(5) })
  })

  it('knows the cost of a visit whose agent never started, but not of one without a price', () => {
    const history = historyOf([0, { type: 'added' }], [1, start('a#1')], [2, { type: 'visit.failed', visit: 'a#1', reason: 'No sandbox' }], [3, start('a#2')], [4, finish('a#2')], [5, to('rejected')])
    expect(recordOf(taskIn('rejected'), history)).toMatchObject({ result: 'rejected', unknownCosts: 1 })
  })

  it("leaves out the night in which a failed task waited from its agents' work, and counts help once", () => {
    const history = historyOf(
      [0, { type: 'added' }],
      [0, to('running')],
      [0, start('a#1')],
      [0, start('b#1')],
      [2, to('failed')],
      [500, { type: 'visit.failed', visit: 'a#1', reason: 'It was cut off' }],
      [500, { type: 'visit.failed', visit: 'b#1', reason: 'It was cut off' }],
      [500, { type: 'retried', visit: 'a#1', by: 'me' }],
      [500, { type: 'retried', visit: 'b#1', by: 'me' }],
      [500, to('queued')],
      [501, to('cancelled')],
    )
    expect(recordOf(taskIn('cancelled'), history)).toMatchObject({ workMs: minutes(4), yourMs: minutes(498), totalMs: minutes(501), steppedIn: { help: 1 } })
  })

  it('leaves out the time between two reviews of the same pull request', () => {
    const history = historyOf([0, { type: 'added' }], [5, to('done')], [900, { type: 'review.asked' }], [900, to('queued')], [910, to('done')])
    expect(recordOf(taskIn('done'), history)).toMatchObject({ result: 'done', endedAt: at(910), totalMs: minutes(15) })
  })

  it('tells a closed pull request from a task that you cancelled, and has nothing for one that goes on', () => {
    const history = historyOf([0, { type: 'added' }], [5, { type: 'pull_request.closed' }], [5, to('cancelled')])
    expect(recordOf(taskIn('cancelled'), history)?.result).toBe('closed')
    expect(recordOf(taskIn('stuck'), history)).toBeUndefined()
  })
})

describe('outcomeOf', () => {
  it('adds up the work of agents, also when a visit failed', () => {
    const history = [
      { type: 'added', at: at(0) },
      { type: 'visit.started', visit: 'build#1', at: at(1) },
      { type: 'visit.failed', visit: 'build#1', at: at(3), usage: { tokens: 5 } },
      { type: 'visit.started', visit: 'build#2', at: at(4) },
      { type: 'visit.finished', visit: 'build#2', at: at(8), usage: { tokens: 7, usd: 0.2 } },
      { type: 'pull_request.opened', at: at(10) },
      { type: 'round.started', round: 1, at: at(20) },
    ] as unknown as HistoryEntry[]
    expect(outcomeOf(history, Date.parse(at(30)))).toEqual({ rounds: 1, usage: { tokens: 12, usd: 0.2 }, workMs: minutes(6), openMs: minutes(20), totalMs: minutes(30) })
  })
})
