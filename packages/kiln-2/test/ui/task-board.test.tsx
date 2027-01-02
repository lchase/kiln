import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskBoard } from '@/components/task-board'
import { boardOf, checkCountsLabel, COLUMNS, planStatus, taskStatus } from '@/lib/board-view'
import { TasksPage } from '@/pages/tasks'
import { START_QUESTION, type TicketPlanSummary } from '../../src/plan.js'
import type { TaskState, TaskSummary } from '../../src/task.js'

const at = '2026-12-20T10:00:00.000Z'
const now = new Date('2026-12-20T10:12:30.000Z')
const PULL = 'https://github.com/me/app/pull/3'

const task = (id: number, state: TaskState, more: Partial<TaskSummary> = {}): TaskSummary => ({
  id, state, title: `Task ${id}`, source: 'github', dedupeKey: `github:me/app#${id}`, repo: 'me/app', workflow: 'default', blockedBy: [], createdAt: at, updatedAt: at, position: id, usage: { tokens: 0 }, ...more,
})
const plan = (id: number, more: Partial<TicketPlanSummary> = {}): TicketPlanSummary => ({
  id, repo: 'me/app', title: `Plan ${id}`, createdAt: at, updatedAt: at, tickets: 4, isApproved: true, isPaused: false, isEnded: false, taskIds: [], ...more,
})
const status = (one: TaskSummary, more: { plan?: TicketPlanSummary } = {}) => taskStatus(one, { now, stages: [{ name: 'build', worker: 'builder', approvals: [] }], ...more })
const board = (tasks: TaskSummary[], plans: TicketPlanSummary[] = []) => renderToStaticMarkup(<TaskBoard tasks={tasks} plans={plans} stages={[]} showsKind={false} />)
/** The cards in the markup, by the title of what they are about. */
const cards = (markup: string) => new Map(markup.split('<li ').slice(1).map((card) => [/<a[^>]*>([^<]*)</.exec(card)?.[1], card]))

// Without a browser, the address has no query.
const query = vi.hoisted((): Record<string, string | undefined> => ({}))
vi.mock('@/lib/router', async (load) => ({ ...(await load<object>()), useQuery: (name: string) => [query[name], () => {}] }))

afterEach(() => {
  vi.unstubAllGlobals()
  delete query.plan
})

describe('the columns of the board', () => {
  const columns = (tasks: TaskSummary[], plans: TicketPlanSummary[] = []) => {
    const found = boardOf(tasks, plans)
    return Object.fromEntries(COLUMNS.map((name) => [name, found[name].map(({ key }) => key)]))
  }

  it('hold every task once, by where work on it is', () => {
    const states: TaskState[] = ['queued', 'blocked', 'running', 'waiting', 'stuck', 'failed', 'in_review', 'done', 'rejected', 'cancelled']
    expect(columns(states.map((state, index) => task(index, state)))).toEqual({
      needsYou: ['task 3', 'task 4', 'task 5'],
      notStarted: ['task 0', 'task 1'],
      running: ['task 2'],
      inReview: ['task 6'],
      finished: ['task 7', 'task 8', 'task 9'],
    })
  })

  it("don't send a task back when it waits for its next stage or round", () => {
    const found = columns([task(1, 'queued', { factoryVersion: 'v' }), task(2, 'queued', { factoryVersion: 'v', pullRequest: PULL })])
    expect(found).toMatchObject({ notStarted: [], running: ['task 1'], inReview: ['task 2'] })
  })

  it('show what waited longest, starts next or ended last first', () => {
    const later = '2026-12-20T11:00:00.000Z'
    const found = columns([
      task(9, 'waiting', { updatedAt: later }), task(8, 'waiting'), task(7, 'blocked'), task(6, 'queued'), task(5, 'queued'), task(4, 'queued', { isHeld: true }),
      task(3, 'done'), task(2, 'done', { updatedAt: later }),
    ])
    expect(found).toMatchObject({ needsYou: ['task 8', 'task 9'], notStarted: ['task 5', 'task 6', 'task 4', 'task 7'], finished: ['task 2', 'task 3'] })
  })

  it('hold a plan that asks something or was never started, and no other', () => {
    const found = columns([], [plan(1, { isApproved: false, asks: START_QUESTION }), plan(2, { isApproved: false }), plan(3), plan(4, { isEnded: true, isApproved: false }), plan(5, { asks: 'It changed' })])
    expect(found).toMatchObject({ needsYou: ['plan 1', 'plan 5'], notStarted: ['plan 2'] })
  })
})

describe('the status on a card', () => {
  it('is the verdict for a dependency update that waits for you', () => {
    const update = (verdict: 'safe' | 'fix' | 'hold') => status(task(1, 'waiting', { verdict: { verdict, why: 'It moved `x`.' } }))
    expect(update('safe')).toMatchObject({ tone: 'pass', label: 'Safe to merge', says: 'It moved x.' })
    expect(update('fix')).toMatchObject({ tone: 'changes', label: 'Needs a fix' })
    expect(update('hold')).toMatchObject({ tone: 'destructive', label: 'Hold' })
  })

  it('has the color of what it means, and none when nothing stands out', () => {
    const tones = (all: TaskSummary[]) => all.map((one) => status(one).tone)
    expect(tones([task(1, 'waiting'), task(1, 'stuck'), task(1, 'failed'), task(1, 'running')])).toEqual(['human', 'destructive', 'destructive', 'live'])
    const review = (who: 'you' | 'kiln' | 'checks' | 'reviewer', more = {}) => task(1, 'in_review', { pullRequest: PULL, turn: { who, why: 'why', ...more } })
    expect(tones([review('you', { canMerge: true }), review('you', { hasReturned: true }), review('you'), review('kiln'), review('checks'), review('reviewer')])).toEqual(['pass', 'human', 'changes', 'live', undefined, undefined])
    expect(tones([task(1, 'queued'), task(1, 'blocked'), task(1, 'done'), task(1, 'rejected'), task(1, 'cancelled')])).toEqual(Array(5).fill(undefined))
  })

  it('says what it asks, and for how long', () => {
    expect(status(task(1, 'waiting', { reason: 'Approve the plan?\n\nprinted' }))).toMatchObject({ label: 'Question', says: 'Approve the plan?', aside: '12m' })
    expect(status(task(1, 'stuck', { reason: 'It went back 3 times.' }))).toMatchObject({ label: 'Stuck', says: 'It went back 3 times.' })
  })

  it('names the worker and the stage', () => {
    expect(status(task(1, 'running', { visit: 'build#2' }))).toMatchObject({ label: 'builder', says: 'build, try 2' })
    expect(status(task(1, 'running'))).toMatchObject({ label: 'Running' })
  })

  it('says why a task that could go on does not', () => {
    expect(status(task(1, 'queued'))).toMatchObject({ label: 'Queued', says: 'Waits for its turn' })
    expect(status(task(1, 'queued', { isHeld: true }))).toMatchObject({ label: 'Paused', says: 'You paused this kind of work' })
    expect(status(task(1, 'queued'), { plan: plan(1, { isPaused: true }) })).toMatchObject({ label: 'Paused', says: 'Its plan is paused' })
    expect(status(task(1, 'queued', { factoryVersion: 'v', reason: 'A limit is reached' }))).toMatchObject({ label: 'Paused', says: 'A limit is reached' })
    expect(status(task(1, 'blocked', { reason: 'It waits for #2' }))).toMatchObject({ label: 'Blocked', says: 'It waits for #2' })
  })

  it('counts the checks only while they are what it waits for', () => {
    const checkCounts = { passed: 4, failed: 0, running: 2 }
    const waits = (who: 'checks' | 'reviewer', more = {}) => status(task(1, 'in_review', { pullRequest: PULL, turn: { who, why: 'why' }, ...more }))
    expect(waits('checks', { checkCounts })).toMatchObject({ checks: checkCounts, says: undefined })
    expect(waits('checks')).toMatchObject({ checks: undefined, says: 'why' })
    expect(waits('checks', { checkCounts: { passed: 0, failed: 0, running: 0 } })).toMatchObject({ checks: undefined, says: 'why' })
    expect(waits('reviewer', { checkCounts })).toMatchObject({ checks: undefined, says: 'why' })
    expect(checkCountsLabel(checkCounts)).toBe('4 of 6 passed, 2 running')
    expect(checkCountsLabel({ passed: 1, failed: 1, running: 0 })).toBe('1 of 2 passed, 1 failed')
  })

  it('says how a task ended', () => {
    expect(status(task(1, 'done', { pullRequest: PULL, usage: { tokens: 5, usd: 1.5 } }))).toMatchObject({ pullRequest: PULL, says: undefined, aside: '$1.50' })
    expect(status(task(1, 'done')).says).toBe('No pull request')
    expect(status(task(1, 'done', { outcome: 'Review posted' })).says).toBe('Review posted')
    expect(status(task(1, 'rejected', { pullRequest: PULL })).says).toBe('Rejected')
  })

  it('tells a plan to approve from one that asks something else, and from one that you put aside', () => {
    expect(planStatus(plan(1, { isApproved: false, asks: START_QUESTION }), now)).toMatchObject({ tone: 'human', label: 'Approval', says: '4 tickets, none started' })
    expect(planStatus(plan(1, { asks: 'Its files changed' }), now)).toMatchObject({ tone: 'human', label: 'Question', says: 'Its files changed' })
    expect(planStatus(plan(1, { isApproved: false }), now)).toEqual({ label: 'Put aside', aside: expect.any(String), at, says: '4 tickets, none started' })
  })
})

describe('the board', () => {
  it('has the same number of things that need you as the line under the title', () => {
    const markup = renderToStaticMarkup(<TasksPage tasks={[task(1, 'waiting')]} sources={[]} plans={[plan(1, { isApproved: false, asks: START_QUESTION })]} />)
    expect(markup.replaceAll('<!-- -->', '')).toContain('>2 needs you<')
  })

  it('keeps every column, and says so when one is empty', () => {
    const markup = board([task(1, 'running')])
    expect([...markup.matchAll(/<section aria-label="([^"]+)"/g)].map(([, title]) => title)).toEqual(['Needs you', 'Not started', 'Running', 'In review', 'Finished'])
    expect(markup).toContain('Nothing waits for you.')
    expect(markup).not.toContain('No agent is working.')
  })

  it("doesn't show checks that still run as done", () => {
    const checks = (checkCounts: { passed: number; failed: number; running: number }) =>
      board([task(1, 'in_review', { pullRequest: PULL, turn: { who: 'checks', why: 'why' }, checkCounts })])
    const running = checks({ passed: 0, failed: 0, running: 1 })
    expect(running).toContain('bg-live/30')
    expect(running).toContain('motion-reduce:animate-none')
    expect(running).not.toContain('bg-pass')
    const passed = checks({ passed: 1, failed: 0, running: 0 })
    expect(passed).toContain('bg-pass')
    expect(passed).not.toContain('bg-live')
  })

  it('shows the last few finished tasks first', () => {
    const markup = board(Array.from({ length: 12 }, (_, id) => task(id, 'done')))
    expect(cards(markup).size).toBe(5)
    expect(markup.replaceAll('<!-- -->', '')).toContain('Show the other 7')
  })

  it("picks out one plan's tasks, also those that ended long ago", () => {
    query.plan = '1'
    const tasks = [task(1, 'done', { updatedAt: '2026-12-01T10:00:00.000Z' }), task(2, 'running'), ...Array.from({ length: 6 }, (_, index) => task(index + 10, 'done'))]
    const picked = board(tasks, [plan(1, { title: 'Refunds', taskIds: [1, 2] })])
    const found = cards(picked)
    expect(found.size).toBe(7)
    expect([...found].filter(([, card]) => !/^[^>]*opacity-50/.test(card)).map(([title]) => title)).toEqual(['Task 2', 'Task 1'])
    expect(picked).toMatch(/role="status".*Refunds.*1 of 2 merged, 1 running.*href="\/plans\/1".*Clear/s)
    expect(found.get('Task 2')).toContain('aria-pressed="true"')
  })

  it('is one of two views, and the list is the first until you picked the board', () => {
    const page = () => renderToStaticMarkup(<TasksPage tasks={[task(1, 'running')]} sources={[]} />)
    expect(page()).toMatch(/aria-selected="true"[^>]*>(<svg.*?<\/svg>)? ?List/)
    expect(page()).not.toContain('Not started')
    vi.stubGlobal('localStorage', { getItem: () => 'board' })
    expect(page()).toContain('Not started')
  })
})
