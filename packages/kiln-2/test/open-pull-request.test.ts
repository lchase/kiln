import { describe, expect, it } from 'vitest'
import { canBeReady, commentsForKiln, isForYou, nextRound, ROUND_QUESTION, stepsToMerge, threadsOf, turnOf } from '../src/open-pull-request.js'
import type { HistoryEntry, Task } from '../src/task.js'

const PULL = 'https://github.com/me/app/pull/7'
const base = [
  { type: 'visit.finished', visit: 'build#1', output: {}, commit: 'aaa' },
  { type: 'pull_request.opened', url: PULL, draft: true },
  { type: 'pull_request.status', draft: false, author: 'lawrence' },
]
const task = { state: 'in_review', pullRequest: PULL, baseCommit: '000' } as Task
const historyOf = (...events: object[]) => [...base, ...events].map((event, index) => ({ position: index + 1, taskId: 1, at: '2026-12-27T10:00:00Z', ...event }) as HistoryEntry)

const checked = (commit: string, ...checks: object[]) => ({ type: 'pull_request.checked', commit, checks })
const passed = checked('aaa', { name: 'test', result: 'passed' })
const failed = checked('aaa', { name: 'test', result: 'failed', log: 'x' })
const review = (by: string, verdict: string, text = '') => ({ type: 'pull_request.reviewed', id: 1, by, verdict, text, url: `${PULL}#r` })
const onLine = (id: number, by: string, more: object = {}) => ({ type: 'pull_request.commented', id, by, text: `text ${id}`, file: 'a.ts', line: 3, url: `${PULL}#c${id}`, ...more })
const comment = (id: number, by: string, more: object = {}) => ({ type: 'pull_request.commented', id, by, text: `text ${id}`, url: `${PULL}#i${id}`, ...more })
const pushed = { type: 'pull_request.pushed', commit: 'bbb', commits: 1, by: ['Lawrence'] }
const passedAgain = checked('bbb', { name: 'test', result: 'passed' })

describe('who acts next on a pull request', () => {
  const turn = (...events: object[]) => turnOf(task, historyOf(...events))

  it('is GitHub until its checks on the newest commit have ended', () => {
    expect(turn()?.who).toBe('checks')
    expect(turn(passed, pushed)?.who).toBe('checks')
    expect(turn(passed)?.who).not.toBe('checks')
    expect(turn(checked('aaa'))).toMatchObject({ who: 'reviewer' })
  })

  it('is you when a check failed and Kiln leaves it alone', () => {
    expect(turn(failed)).toEqual({ who: 'you', why: '1 check failed: test' })
    expect(turn(checked('aaa', { name: 'test', result: 'failed', alsoOnMain: true }))).toEqual({ who: 'you', why: '1 check failed, on the main branch too: test' })
  })

  it('is you for a draft, and a reviewer after that', () => {
    expect(turn(passed, { type: 'pull_request.status', draft: true, author: 'lawrence' })).toEqual({ who: 'you', why: 'It is still a draft' })
    expect(turn(passed)).toEqual({ who: 'reviewer', why: 'Nobody has approved it yet' })
  })

  it('is you when a reviewer wants something, and the reviewer once there is a new commit', () => {
    expect(turn(passed, review('maria', 'changes requested'))).toEqual({ who: 'you', why: 'maria asked for changes' })
    expect(turn(passed, review('maria', 'changes requested'), pushed, passedAgain)).toMatchObject({ who: 'reviewer', why: expect.stringContaining('maria') })
    expect(turn(passed, review('maria', 'changes requested'), review('tomas', 'approved'))?.who).toBe('you')
    expect(turn(passed, onLine(1, 'maria'))).toEqual({ who: 'you', why: '1 thread waits for an answer' })
    expect(turn(passed, onLine(1, 'maria'), onLine(2, 'lawrence', { replyTo: 1 }))?.who).toBe('reviewer')
  })

  it('is you to merge it once it is approved', () => {
    expect(turn(passed, review('maria', 'changes requested'), pushed, passedAgain, review('maria', 'approved'))).toEqual({ who: 'you', why: 'It is approved and its checks have passed, so you can merge it', canMerge: true })
  })

  it('is Kiln in a round, and you when that needs help or you took over', () => {
    const round = { type: 'round.started', round: 2, commit: 'aaa' }
    const inState = (state: string, ...events: object[]) => turnOf({ ...task, state } as Task, historyOf(...events))
    expect(inState('running', failed, round)).toEqual({ who: 'kiln', why: 'Kiln works on round 2' })
    expect(stepsToMerge(task, historyOf(failed, round))[0]).toEqual({ who: 'kiln', text: '1 check failed: test' })
    expect(inState('stuck', failed)?.who).toBe('you')
    expect(inState('in_review', { type: 'pull_request.taken_over', by: 'lawrence' })).toEqual({ who: 'you', why: 'You took it over' })
    expect(inState('done', passed)).toBeUndefined()
    expect(turnOf({ ...task, pullRequest: undefined }, historyOf())).toBeUndefined()
  })
})

describe('threads', () => {
  it('puts replies with the comment that started it, whatever the order they were found in', () => {
    const [first, second] = threadsOf(historyOf(onLine(8, 'lawrence', { replyTo: 5 }), onLine(6, 'Copilot', { file: 'b.ts', isBot: true }), onLine(5, 'maria')))
    expect(first).toMatchObject({ file: 'a.ts', line: 3, state: 'answered', url: `${PULL}#c8`, comments: [{ id: 5 }, { id: 8 }] })
    expect(second).toMatchObject({ file: 'b.ts', state: 'open' })
  })

  it('says which commit came after the last word', () => {
    expect(threadsOf(historyOf(onLine(1, 'maria'), pushed))).toMatchObject([{ state: 'changed', commit: 'bbb' }])
    const dropped = { type: 'round.finished', round: 1, commit: 'aaa', result: 'stopped' }
    expect(threadsOf(historyOf(onLine(1, 'maria'), dropped))).toMatchObject([{ state: 'open' }])
  })

  it('keeps what is about the whole pull request together, and waits for no answer to a bot or an approval there', () => {
    const [all, ...rest] = threadsOf(historyOf(comment(1, 'coverage', { isBot: true }), review('maria', 'approved', 'Nice.')))
    expect(rest).toEqual([])
    expect(all).toMatchObject({ state: 'quiet', comments: [{ by: 'coverage' }, { by: 'maria' }] })
    expect(threadsOf(historyOf(comment(1, 'maria')))).toMatchObject([{ state: 'open' }])
    expect(threadsOf(historyOf(review('maria', 'changes requested', 'Add a test.')))).toMatchObject([{ state: 'open' }])
    expect(threadsOf(historyOf(comment(1, 'maria'), comment(2, 'lawrence')))).toMatchObject([{ state: 'answered' }])
  })
})

describe('comments that Kiln answers', () => {
  const copilot = (id: number, more: object = {}) => onLine(id, 'Copilot', { isBot: true, forKiln: true, ...more })
  const round = (result: string, ...answers: object[]) => ({ type: 'round.finished', round: 1, commit: 'bbb', result, answers })

  it('wait for Kiln, and not for you, until they are resolved', () => {
    expect(turnOf(task, historyOf(passed, copilot(1)))).toEqual({ who: 'kiln', why: '1 comment waits for Kiln to answer' })
    expect(turnOf(task, historyOf(passed, copilot(1), { type: 'pull_request.threads', resolved: [1] }))?.who).toBe('reviewer')
    // It was deleted on GitHub, so nothing can resolve it.
    expect(threadsOf(historyOf(copilot(1), { type: 'pull_request.replied', comment: 1 }))[0]?.state).toBe('answered')
    // Resolved by someone, but then taken up again.
    expect(threadsOf(historyOf(onLine(1, 'maria'), { type: 'pull_request.threads', resolved: [1] }, { type: 'pull_request.threads', resolved: [] }))[0]?.state).toBe('open')
  })

  it('are open again when their round was dropped, and when what was fixed is said again', () => {
    const ids = (...events: object[]) => commentsForKiln(historyOf(...events)).ofBots.map(({ id }) => id)
    expect(ids(copilot(1), round('stopped', { comment: 1, fixed: true, reply: 'x' }))).toEqual([1])
    expect(ids(copilot(1), round('pushed', { comment: 1, fixed: true, reply: 'x' }))).toEqual([])
    const [first, again] = [copilot(1, { text: 'Bad name' }), copilot(2, { text: 'bad  name' })]
    expect(ids(first, round('pushed', { comment: 1, fixed: true, reply: 'x' }), again)).toEqual([2])
    expect(ids(first, round('unchanged', { comment: 1, fixed: false, reply: 'x' }), again)).toEqual([])
    expect(ids(first, round('unchanged', { comment: 1, fixed: false, reply: 'x' }), { ...again, file: 'b.ts' })).toEqual([2])
  })
})

describe('comments of people that Kiln works on', () => {
  const [started, asked] = [{ type: 'round.started', round: 1, commit: 'aaa', comments: [1], needsApproval: true }, { type: 'round.asked', round: 1, commit: 'aaa', answers: [] }]
  const done = (...answers: object[]) => ({ type: 'round.finished', round: 1, commit: 'bbb', result: 'pushed', answers })
  const agreed = [started, done({ comment: 1, fixed: true, reply: 'x' }), { type: 'pull_request.replied', comment: 1 }]
  const reply = onLine(50, 'lawrence', { replyTo: 1, byKiln: true })
  const next = (...events: object[]) => nextRound(historyOf(...events)).comments.map(({ id }) => id)
  const maria = (id: number, more: object = {}) => onLine(id, 'maria', { forKiln: true, ...more })

  it('are only those of people who may write, and not the ones that you answered', () => {
    expect(next(maria(1), onLine(2, 'stranger'), maria(3), onLine(4, 'lawrence', { replyTo: 3 }))).toEqual([1])
    expect(next(onLine(2, 'stranger'), maria(3, { replyTo: 2 }))).toEqual([2])
    expect(next(comment(1, 'maria', { forKiln: true }), comment(2, 'lawrence'), comment(3, 'maria', { forKiln: true }))).toEqual([3])
  })

  it('come after what needs no approval', () => {
    const all = [maria(1), onLine(2, 'Copilot', { isBot: true, forKiln: true })]
    expect(nextRound(historyOf(...all))).toMatchObject({ comments: [{ id: 2 }] })
    expect(nextRound(historyOf(...all)).needsApproval).toBeUndefined()
    expect(nextRound(historyOf(failed, maria(1)))).toMatchObject({ failed: [{ name: 'test' }], comments: [] })
    // A person in a bot's thread reads the answer too.
    expect(nextRound(historyOf(all[1]!, maria(3, { replyTo: 2 })))).toMatchObject({ comments: [{ id: 2 }], needsApproval: true })
  })

  it('go to nobody but you while they wait for you, and when you kept them', () => {
    expect(turnOf({ ...task, state: 'waiting' }, historyOf(passed, maria(1), started, asked))).toEqual({ who: 'you', why: ROUND_QUESTION })
    expect(threadsOf(historyOf(maria(1), started, done()))).toMatchObject([{ state: 'open' }])
    expect(next(maria(1), started, done())).toEqual([])
    expect(threadsOf(historyOf(maria(1), started, done(), onLine(2, 'lawrence', { replyTo: 1 })))).toMatchObject([{ state: 'answered' }])
  })

  it('come to you when the reviewer writes again, but not when they resolve it', () => {
    const again = maria(60, { replyTo: 1 })
    expect(threadsOf(historyOf(maria(1), ...agreed, reply))).toMatchObject([{ state: 'answered' }])
    expect(threadsOf(historyOf(maria(1), ...agreed, reply, again))).toMatchObject([{ state: 'open', hasReturned: true }])
    expect(next(maria(1), ...agreed, reply, again)).toEqual([])
    expect(threadsOf(historyOf(maria(1), ...agreed, reply, again, { type: 'pull_request.threads', resolved: [1] }))).toMatchObject([{ state: 'resolved' }])
    // Kiln resolves a bot's thread itself, so that says nothing here.
    expect(threadsOf(historyOf(onLine(1, 'Copilot', { isBot: true, forKiln: true }), ...agreed, reply, again, { type: 'pull_request.threads', resolved: [1] }))).toMatchObject([{ hasReturned: true }])
  })

  it('leave it to the reviewer to look again, once they have an answer', () => {
    const asks = { ...review('maria', 'changes requested', 'Add docs.'), forKiln: true }
    const replied = [started, { ...done({ comment: 1, fixed: false, reply: 'x' }), commit: 'aaa', result: 'unchanged' }, { type: 'pull_request.replied', comment: 1 }]
    expect(next(asks)).toEqual([1])
    expect(turnOf(task, historyOf(passed, asks, ...replied, comment(9, 'lawrence', { byKiln: true })))).toMatchObject({ who: 'reviewer' })
  })
})

it('offers a draft as ready only when nothing else is left to do', () => {
  const draft = { type: 'pull_request.status', draft: true, author: 'lawrence' }
  const can = (...events: object[]) => canBeReady(task, historyOf(draft, ...events))
  expect(can(passed)).toBe(true)
  expect(can()).toBe(false)
  expect(can(failed)).toBe(false)
  expect(can(checked('aaa', { name: 'test', result: 'failed', alsoOnMain: true }))).toBe(false)
  expect(can(passed, pushed)).toBe(false)
  expect(can(passed, onLine(1, 'maria'))).toBe(false)
  expect(can(passed, onLine(1, 'Copilot', { isBot: true, forKiln: true }))).toBe(false)
  expect(can(passed, { type: 'pull_request.taken_over', by: 'lawrence' })).toBe(false)
  expect(can(passed, { type: 'round.started', round: 1, commit: 'aaa' })).toBe(false)
  expect(canBeReady(task, historyOf(passed))).toBe(false)
})

it('needs you for an answer, for help or to merge', () => {
  expect(isForYou({ state: 'stuck' })).toBe(true)
  expect(isForYou({ state: 'in_review', turn: { who: 'you', why: '', canMerge: true } })).toBe(true)
  expect(isForYou({ state: 'in_review', turn: { who: 'you', why: '' } })).toBe(false)
})
