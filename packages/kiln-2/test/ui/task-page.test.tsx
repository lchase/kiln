import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskTabs } from '@/pages/task'
import { recordFacts } from '@/lib/task-view'
import type { HistoryEntry, Task, TaskDetails, TaskRecord, TaskState, TaskSummary } from '../../src/task.js'

const at = '2026-12-20T10:00:00.000Z'
const PULL_REQUEST = 'https://github.com/me/app/pull/3'

function details(state: TaskState, pullRequest?: string): TaskDetails {
  const task: Task = {
    id: 1, state, title: 'Add a button', text: 'The ticket text', source: 'github', dedupeKey: 'github:me/app#1', repo: 'me/app', workflow: 'default',
    blockedBy: [], createdAt: at, updatedAt: at, position: 4, branch: 'kiln/1', pullRequest,
  } as Task
  const history = [
    { type: 'visit.started', visit: 'build#1', runId: 'r1' },
    { type: 'visit.finished', visit: 'build#1', output: { summary: 'Done' }, commit: 'abc1234' },
    ...(pullRequest ? [{ type: 'pull_request.opened', url: pullRequest, draft: false }] : []),
  ].map((entry, index) => ({ position: index + 1, taskId: 1, at, ...entry }) as HistoryEntry)
  return { task, history, stages: [{ name: 'build', worker: 'builder', approvals: [] }] } as unknown as TaskDetails
}

const summary = ({ task }: TaskDetails) => ({ ...task, usage: { tokens: 0 } }) as unknown as TaskSummary

/** The task's tabs, opened at an address. */
function page(search: string, state: TaskState = 'in_review', pullRequest: string | undefined = PULL_REQUEST, isReview = false): string {
  vi.stubGlobal('location', { search, pathname: '/tasks/1' })
  const shown = details(state, pullRequest)
  return renderToStaticMarkup(<TaskTabs details={shown} summary={summary(shown)} now={new Date(at)} isReview={isReview} picked={new Set()} />)
}

const tabNames = (markup: string) => [...markup.matchAll(/role="tab"[^>]*>(?:<svg[^>]*aria-hidden="true"[^>]*>.*?<\/svg>)([^<]*)</g)].map(([, name]) => name)
const openTab = (markup: string) => /role="tab" aria-selected="true"[^>]*>(?:<svg.*?<\/svg>)?([^<]*)</.exec(markup)?.[1]

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a task's tabs", () => {
  it('are Result, Changes, Stages and History, each with an icon, in one row on every tab', () => {
    for (const tab of ['result', 'changes', 'stages', 'history']) {
      const markup = page(`?tab=${tab}`)
      expect(tabNames(markup)).toEqual(['Result', 'Changes', 'Stages', 'History'])
      expect(markup.match(/role="tablist"/g)).toHaveLength(1)
    }
  })

  it('show the result, the pull request on GitHub and the ticket on Result', () => {
    const markup = page('?tab=result')
    expect(markup).toContain('How it was checked')
    expect(markup).toContain('On GitHub')
    expect(markup).toContain('Comments')
    expect(markup).toContain("GitHub&#x27;s checks")
    expect(markup).toMatch(/aria-expanded="false"[^>]*>.*Ticket</)
    expect(markup).not.toContain('What changed')
  })

  it('show the diff on Changes, and the run on History', () => {
    expect(page('?tab=changes')).toContain('What changed')
    const history = page('?tab=history')
    expect(history).toContain('Factory version')
    expect(history).toContain('kiln/1')
  })

  it('say on History what a finished task took', () => {
    const record: TaskRecord = {
      result: 'cancelled', endedAt: '', usage: { tokens: 0 }, unknownCosts: 1, workMs: 300_000, totalMs: 3_600_000, yourMs: 60_000,
      steppedIn: { approvals: 2, questions: 1, help: 0, sentBack: 1 }, wentBack: 1, rounds: 0, ranWith: { models: [], claudeCode: [], kiln: [] },
    }
    expect(recordFacts(record)).toEqual([
      ['Cost not known for', '1 stage'],
      ['Agents worked', '5m 0s'],
      ['Waited for you', '1m'],
      ['You stepped in', '2 approvals, 1 question, sent it back once'],
      ['Work went back', 'once'],
    ])
  })

  it('open an old link on the tab that shows it now', () => {
    expect(openTab(page('?tab=pull-request'))).toBe('Result')
    expect(openTab(page('?tab=review&part=changes'))).toBe('Changes')
    expect(openTab(page('?tab=details'))).toBe('History')
  })

  it('open a finished task on Result, and a running one on Stages', () => {
    expect(openTab(page('', 'done'))).toBe('Result')
    expect(openTab(page('', 'in_review'))).toBe('Result')
    expect(openTab(page('', 'waiting', undefined, true))).toBe('Result')
    expect(openTab(page('', 'running', undefined))).toBe('Stages')
  })

  it('leave out Changes until a stage changed files, and say on Result that there is nothing yet', () => {
    vi.stubGlobal('location', { search: '?tab=changes', pathname: '/tasks/1' })
    const shown = { ...details('cancelled'), history: [] }
    const markup = renderToStaticMarkup(<TaskTabs details={shown} summary={summary(shown)} now={new Date(at)} isReview={false} picked={new Set()} />)
    expect(tabNames(markup)).toEqual(['Result', 'Stages', 'History'])
    expect(openTab(markup)).toBe('Result')
    expect(markup).toContain('No stage has left a result.')
  })

  it('leave out Stages for an update that no agent works on, and open it on Result with its description', () => {
    vi.stubGlobal('location', { search: '', pathname: '/tasks/1' })
    const plain = details('running')
    const shown = { ...plain, task: { ...plain.task, pull: { isUpdate: true }, reportedBy: 'renovate' }, history: [], stages: [] } as unknown as TaskDetails
    const markup = renderToStaticMarkup(<TaskTabs details={shown} summary={summary(shown)} now={new Date(at)} isReview={false} picked={new Set()} />)
    expect(tabNames(markup)).toEqual(['Result', 'History'])
    expect(openTab(markup)).toBe('Result')
    expect(markup).toMatch(/aria-expanded="false"[^>]*>.*Description</)
  })
})
