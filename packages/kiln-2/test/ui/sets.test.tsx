import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RerunList } from '@/components/rerun-list'
import { TaskPage } from '@/pages/task'
import { recordFacts } from '@/lib/task-view'
import { PastTaskList, SetList, TaskPicker } from '@/pages/sets'
import type { PastTaskSetNow, RerunSummary } from '../../src/past-tasks.js'

const task = (id: number, more: Partial<PastTaskSetNow['tasks'][number]> = {}): PastTaskSetNow['tasks'][number] => ({
  id, source: 'manual', dedupeKey: `t${id}`, repo: 'me/app', title: `Task ${id}`, text: 'Do it.', workflow: 'w', pullRequest: `https://github.com/me/app/pull/${id}`,
  start: 'abcdef0123', change: { from: 'a', to: 'b' }, answers: [], ...more,
})
const set = (tasks: PastTaskSetNow['tasks']): PastTaskSetNow => ({ id: 1, name: 'Small fixes', createdAt: '2026-12-30T00:00:00.000Z', tasks })
const text = (node: React.ReactNode) => renderToStaticMarkup(node).replaceAll('<!-- -->', '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replaceAll('&#x27;', "'")

describe('the pages of the task sets', () => {
  it('say how many tasks a set has, and how many of them can not be run', () => {
    expect(text(<SetList sets={[]} />)).toContain('You have no set yet')
    expect(text(<SetList sets={[set([task(1), task(2, { problem: 'Gone' })])]} />)).toContain("Small fixes 2 tasks , 1 of them can't be run now")
  })

  it('show where each task started, and what is wrong with it', () => {
    const page = text(<PastTaskList set={set([task(1, { answers: [{ visit: 'plan#1', question: 'Which?', answer: 'CSV' }] }), task(2, { problem: "Your factory doesn't have me/app any more", undone: { how: 'rewritten' } })])} />)
    expect(page).toContain('started from abcdef0')
    expect(page).toContain('The ticket and your answer')
    expect(page).toContain("It can't be run now. Your factory doesn't have me/app any more.")
    expect(page).toContain('It may be no good example. Most of its lines were gone')
  })

  it('offer nothing when every merged task is in the set', () => {
    expect(text(<TaskPicker tasks={[]} onAdd={() => Promise.reject(new Error())} onDone={() => {}} />)).toContain("none that isn't in this set")
  })

  it('offer to run a task again only when that can be', () => {
    const page = renderToStaticMarkup(<PastTaskList set={set([task(1), task(2, { problem: 'Gone' })])} />)
    expect(page).toContain('Run “Task 1” again')
    expect(page).not.toContain('Run “Task 2” again')
  })
})

describe('a past task that ran again', () => {
  const version = 'abcdef0123'
  const rerun = (more: Partial<RerunSummary> = {}): RerunSummary => ({
    ...task(1), id: 3, position: 9, state: 'done', createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T01:00:00.000Z', usage: { tokens: 5, usd: 1.5 }, questions: 0,
    pullRequest: undefined, blockedBy: [], rerun: { of: 1, factory: { version, folder: '/f/sonnet' }, pullRequest: 'p', start: 's', change: { from: 'a', to: 'b' }, answers: [] }, ...more,
  })

  it('is in a list of its own, with its factory, cost and what it decided itself', () => {
    expect(renderToStaticMarkup(<RerunList reruns={[]} />)).toBe('')
    const list = <RerunList reruns={[rerun({ questions: 2 }), rerun({ id: 2, state: 'failed', rerun: { ...rerun().rerun!, factory: { version, folder: `/home/factories/${version}` } } })]} />
    expect(renderToStaticMarkup(list)).toContain('href="/reruns/3"')
    expect(text(list)).toContain('on /f/sonnet, version abcdef0')
    expect(text(list)).toContain('Decided 2 questions itself')
    expect(text(list)).toContain('on version abcdef0 of your factory')
    expect(text(list)).toContain('$1.50')
  })

  it('says of which task it is, and can only be stopped', () => {
    const page = (state: RerunSummary['state']) => text(<TaskPage summary={rerun({ state })} />)
    expect(page('done')).toContain('Task #1 again on /f/sonnet')
    expect(page('running')).toContain('Cancel')
    for (const state of ['done', 'failed'] as const) expect(page(state)).not.toMatch(/Cancel|Add to a set/)
  })

  it("doesn't call Kiln's answers yours", () => {
    const record = { totalMs: 1, workMs: 1, yourMs: 0, unknownCosts: 0, steppedIn: { approvals: 2, questions: 1, help: 0, sentBack: 0 }, wentBack: 0, rounds: 0 } as Parameters<typeof recordFacts>[0]
    expect(recordFacts(record, true)).toContainEqual(['Kiln answered itself', '2 approvals, 1 question'])
    expect(recordFacts(record, true).flat().join()).not.toMatch(/you/i)
  })
})
