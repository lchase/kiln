import { describe, expect, it } from 'vitest'
import type { Score } from '../src/scores.js'
import { setbacksOf, troublesIn } from '../src/setbacks.js'
import type { HistoryEntry, TaskRecord } from '../src/task.js'

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
type Event = Record<string, unknown> & { type: string }

/** One entry a minute. */
const historyOf = (...events: Event[]) => events.map((event, index) => ({ ...event, at: at(index), position: index + 1, taskId: 7 })) as unknown as HistoryEntry[]
const start = (visit: string, because?: string): Event => ({ type: 'visit.started', visit, runId: 'r', ...(because !== undefined ? { because } : {}) })
const finish = (visit: string, usd = 1, output = {}): Event => ({ type: 'visit.finished', visit, output, usage: { tokens: usd * 10, usd } })
const checks = (visit: string, exitCode: number): Event => ({ type: 'checks.finished', visit, results: [{ command: 'npm run build', exitCode: 0, output: 'ok' }, { command: 'npm test', exitCode, output: 'one failed' }] })
const review = (problem: string) => ({ review: { verdict: 'changes', findings: [{ file: 'src/a.ts', line: 3, problem, fix: 'Add it' }], report: 'Long' } })
const find = (history: HistoryEntry[], usd = 0, more: { afterwards?: TaskRecord['afterwards']; work?: 'change' | 'review' } = {}, scores: Score[] = []) =>
  setbacksOf({ id: 7, factoryVersion: 'v1', work: more.work ?? 'change', record: { usage: { tokens: usd * 10, usd }, afterwards: more.afterwards } as TaskRecord }, history, scores)

describe('the setbacks of a task', () => {
  it('has what a stage found, and what the work cost until that stage was done again', () => {
    const found = find(historyOf(start('d#1/build#1'), finish('d#1/build#1'), start('d#1/review#1'), finish('d#1/review#1', 1, review('No default')), start('d#1/build#2', 'Review found something'), finish('d#1/build#2', 2), start('d#1/review#2'), finish('d#1/review#2', 3, review('')), start('ship#1'), finish('ship#1', 9)))
    expect(found).toEqual([
      { id: '5-stage', task: 7, kind: 'stage', at: at(4), version: 'v1', stage: 'd/review', reason: 'Review found something', troubles: [{ text: 'No default', place: 'src/a.ts:3' }], usage: { tokens: 50, usd: 5 } },
    ])
  })

  it('knows the stage behind a choice of the foreman, and all stages that ran side by side', () => {
    const chosen = find(historyOf(start('review#1'), finish('review#1', 1, review('Slow')), start('foreman#1'), finish('foreman#1', 1, { next_stage: { to: 'build', reason: 'It is slow' } }), start('build#2', 'It is slow')))
    expect(chosen).toMatchObject([{ kind: 'stage', stage: 'review', reason: 'It is slow', troubles: [{ text: 'Slow' }] }])
    const together = find(historyOf(start('r#1/a#1'), start('r#1/b#1'), finish('r#1/a#1', 1, review('One')), finish('r#1/b#1', 1, {}), start('build#2', 'Go back')))
    expect(together).toMatchObject([{ stage: 'r/a', troubles: [{ text: 'One' }] }])
  })

  it('counts failed checks once, with the end of what they printed', () => {
    const found = find(historyOf(start('build#1'), finish('build#1'), checks('build#1', 1), start('build#2', 'npm test failed'), finish('build#2', 2), checks('build#2', 0), start('review#1'), finish('review#1', 4)))
    expect(found).toMatchObject([{ kind: 'checks', stage: 'build', reason: 'npm test failed with exit code 1.', troubles: [{ place: 'npm test', isLog: true, text: 'one failed' }], usage: { usd: 2 } }])
    expect(found).toHaveLength(1)
  })

  it('gives a cost to what went wrong last, so that nothing counts twice', () => {
    const found = find(historyOf(start('review#1'), finish('review#1', 1, review('Bad')), start('build#2', 'Bad'), finish('build#2', 2), checks('build#2', 1), start('build#3', 'npm test failed'), finish('build#3', 3), checks('build#3', 0), start('review#2'), finish('review#2', 4)))
    expect(found.map(({ kind, usage }) => [kind, usage?.usd])).toEqual([['stage', 2 + 4], ['checks', 3]])
  })

  it('leaves out work that only goes on after a break, and what another change on the main branch broke', () => {
    const broken: Event = { type: 'main.merged', visit: 'ship#1/ok', commit: 'c', base: 'b', branch: 'main' }
    expect(find(historyOf(finish('ship#1'), { type: 'approval.answered', visit: 'ship#1/ok', answer: 'approve', by: 'me' }, broken, checks('ship#1/ok', 1), start('build#2', 'main changed')))).toEqual([])
    const paused = find(historyOf(start('review#1'), finish('review#1'), start('build#2', 'Bad'), { type: 'visit.paused', visit: 'build#2', until: at(9) }, start('build#3', 'Bad')))
    expect(paused).toHaveLength(1)
  })

  it('has your own words, and stops counting when you are asked again', () => {
    const found = find(historyOf({ type: 'approval.opened', visit: 'ship#1/ok', about: 'ship#1', question: '?' }, { type: 'approval.answered', visit: 'ship#1/ok', answer: 'revise', by: 'me', note: 'Too wide' }, start('build#2', 'Too wide'), finish('build#2', 2), finish('ship#2', 1), { type: 'approval.opened', visit: 'ship#2/ok', about: 'ship#2', question: '?' }, finish('late#1', 9)))
    expect(found).toMatchObject([{ kind: 'you', stage: 'ship', reason: 'Too wide', usage: { usd: 3 } }])
    expect(found).toHaveLength(1)
  })

  it('has one for the checks and one for the comments of a round, which share its cost', () => {
    const say = (id: number, text: string, more = {}): Event => ({ type: 'pull_request.commented', id, by: 'maria', forKiln: true, text, url: '', ...more })
    const found = find(
      historyOf(say(1, 'Rename it', { file: 'a.ts', line: 2 }), say(2, 'Why?'), say(3, 'Not for Kiln'), { type: 'pull_request.checked', commit: 'c', checks: [{ name: 'lint', result: 'failed', log: 'bad' }, { name: 'slow', result: 'failed', alsoOnMain: true }] }, { type: 'round.started', round: 1, commit: 'c', comments: [1, 2] }, finish('round#1/fix#1', 4), { type: 'round.finished', round: 1, commit: 'd', result: 'pushed', answers: [{ comment: 1, fixed: true, reply: 'Done' }, { comment: 2, fixed: false, reply: 'Because' }] }, { type: 'round.started', round: 2, commit: 'd', update: 'behind' }),
    )
    expect(found).toMatchObject([
      { kind: 'github', reason: 'This check failed on GitHub: lint.', troubles: [{ text: 'bad', place: 'lint' }], usage: { usd: 2 } },
      { kind: 'comments', reason: 'maria asked for a change on the pull request.', troubles: [{ text: 'Rename it', place: 'a.ts:2' }], usage: { usd: 2 } },
    ])
    expect(found).toHaveLength(2)
  })

  it('says how long a question and a stuck task waited', () => {
    const found = find(historyOf({ type: 'question.asked', visit: 'plan#1', question: 'Which?', options: [] }, { type: 'state', from: 'running', to: 'waiting' }, { type: 'question.answered', visit: 'plan#1', answer: 'This', by: 'me' }, start('review#3'), finish('review#3', 1, review('Again')), { type: 'state', from: 'running', to: 'stuck', reason: 'At the limit' }, { type: 'rounds.added', visit: 'review#3', rounds: 1, by: 'me' }))
    expect(found).toMatchObject([
      { kind: 'asked', stage: 'plan', reason: 'Which?', waitedMs: 120_000 },
      { kind: 'help', stage: 'review', reason: 'At the limit', troubles: [{ text: 'Again' }], waitedMs: 60_000 },
    ])
  })

  it('gives lost work all that nothing else has', () => {
    const history = historyOf(finish('review#1', 1, review('Bad')), start('build#2', 'Bad'), finish('build#2', 2), finish('review#2', 1), { type: 'pull_request.closed' })
    expect(find(history, 10).map(({ kind, usage }) => [kind, usage?.usd])).toEqual([['stage', 3], ['lost', 7]])
    expect(find(history, 10, { work: 'review' }).map(({ kind }) => kind)).toEqual(['stage'])
    const undone = { how: 'reverted', by: 'maria', at: at(9), commit: 'abc' } as const
    const later = historyOf({ type: 'pull_request.merged' }, { type: 'pull_request.looked_back', undone })
    expect(find(later, 4, { afterwards: { undone } })).toMatchObject([{ kind: 'lost', reason: 'maria reverted it after the merge.', usage: { usd: 4 } }])
    expect(find(later, 4, { afterwards: { undone, isExcused: true } })).toEqual([])
    expect(find(historyOf({ type: 'approval.answered', visit: 'ship#1/ok', answer: 'reject', by: 'me', note: 'Not needed' }, { type: 'state', from: 'waiting', to: 'rejected' }), 4)).toMatchObject([{ kind: 'lost', reason: 'Not needed' }])
  })

  it('has low scores, by your label when you gave one', () => {
    const score = { id: 1, task: 7, visit: 'build#1', version: 'v0', at: at(1), state: 'done', label: 'good', reason: 'Fine', scorer: { name: 'Quality', labels: [{ value: 'good', score: 1 }, { value: 'too_big', score: 0 }], passingScore: 1 } } as unknown as Score
    expect(find([], 0, {}, [score])).toEqual([])
    expect(find([], 0, {}, [{ ...score, label: 'too_big', reason: 'Four files' }])).toMatchObject([{ kind: 'score', stage: 'build', version: 'v0', reason: 'Quality: too big. Four files' }])
    expect(find([], 0, {}, [{ ...score, yours: { label: 'too_big', by: 'me', at: '' } }])).toMatchObject([{ reason: 'Quality: too big.' }])
  })
})

it('finds what is wrong in lists that a factory names as it likes', () => {
  expect(troublesIn({ proof: { entries: [{ criterion: 'c1', status: 'proven', shows: 'Works' }, { criterion: 'c2', status: 'failed', shows: 'Blank page' }], verdict: 'backend' }, text: 'x', none: null })).toEqual([{ text: 'Blank page' }])
})
