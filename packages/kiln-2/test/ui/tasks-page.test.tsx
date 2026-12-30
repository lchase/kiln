import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CheckInProgress } from '@/components/checks'
import { TasksPage } from '@/pages/tasks'
import type { PlanWindow, SourceStatus, TaskState, TaskSummary } from '../../src/task.js'

const task = (id: number, state: TaskState, more: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  state,
  title: `Task ${state}`,
  source: 'github',
  dedupeKey: `github:me/app#${id}`,
  repo: 'me/app',
  workflow: 'default',
  blockedBy: [],
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
  position: id,
  usage: { tokens: 0 },
  ...more,
})

const page = (tasks: TaskSummary[]) => renderToStaticMarkup(<TasksPage tasks={tasks} sources={[]} />)

/** The groups on the page, by their heading, with what each holds. */
function groups(markup: string): Map<string, string> {
  const sections = markup.split('<section').slice(1)
  return new Map(sections.map((section) => [/<h2[^>]*>(?:<svg.*?<\/svg>)?\s*([^<]*)</.exec(section)?.[1]?.trim() ?? '', section]))
}

/** What a group holds, without its heading. */
function rows(markup: string): Map<string, string> {
  return new Map([...groups(markup)].map(([title, section]) => [title, section.slice(section.indexOf('</h2>'))]))
}

describe('the Tasks page', () => {
  it('has no tiles, no empty groups and no Done badge when every task is finished', () => {
    const markup = page([task(1, 'done', { pullRequest: 'https://github.com/me/app/pull/3' }), task(2, 'done')])
    expect(markup).not.toContain('data-slot="card"')
    expect(markup).not.toContain('Spent so far')
    expect([...groups(markup).keys()]).toEqual(['Finished'])
    expect(markup).not.toContain('>Done<')
  })

  it('puts each task in the group of what it needs', () => {
    const markup = page([task(1, 'waiting'), task(2, 'failed'), task(3, 'running'), task(4, 'queued'), task(5, 'done'), task(6, 'rejected')])
    const found = groups(markup)
    expect([...found.keys()]).toEqual(['Needs you', 'Running', 'Finished'])
    const holds = (group: string) => ['waiting', 'failed', 'running', 'queued', 'done', 'rejected'].filter((state) => found.get(group)?.includes(`>Task ${state}<`))
    expect(holds('Needs you')).toEqual(['waiting', 'failed'])
    expect(holds('Running')).toEqual(['running', 'queued'])
    expect(holds('Finished')).toEqual(['done', 'rejected'])
  })

  it("doesn't repeat a group's name in its rows, but says when a task didn't succeed", () => {
    const found = rows(page([task(1, 'waiting'), task(2, 'failed'), task(3, 'running'), task(4, 'queued'), task(5, 'done'), task(6, 'rejected')]))
    expect(found.get('Needs you')).not.toMatch(/>Needs you</)
    expect(found.get('Needs you')).toContain('>Failed<')
    expect(found.get('Running')).not.toMatch(/>Running</)
    expect(found.get('Running')).toContain('>Queued<')
    expect(found.get('Finished')).not.toContain('>Done<')
    expect(found.get('Finished')).toContain('>Rejected<')
  })

  it('gives each group an icon in its heading, and its table one soft surface without a border', () => {
    const markup = page([task(1, 'waiting'), task(3, 'running'), task(5, 'done')])
    for (const section of groups(markup).values()) {
      expect(section).toMatch(/^[^>]*>\s*<h2[^>]*><svg[^>]*aria-hidden="true"/)
      expect(section).not.toMatch(/class="[^"]*\bborder\b(?!-)[^"]*"/)
    }
  })

  it('counts the tasks and the spend in one line under the title, without zeros', () => {
    const markup = page([task(1, 'waiting'), task(2, 'running', { usage: { tokens: 10, usd: 1.5 } }), task(3, 'done')])
    expect(markup).toMatch(/text-human[^>]*>1 needs you</)
    expect(markup).toContain('1 running')
    expect(markup).not.toContain('0 queued')
    expect(markup).toContain('$1.50 spent')
  })

  it('shows the issue number under the title, and pull request links with an icon', () => {
    const markup = page([task(12, 'done', { url: 'https://github.com/me/app/issues/12', pullRequest: 'https://github.com/me/app/pull/3' })])
    expect(markup).toMatch(/me\/app.*<a[^>]*href="https:\/\/github.com\/me\/app\/issues\/12"[^>]*><svg[^>]*lucide-ticket[^>]*>.*?<\/svg>#12<\/a>/)
    expect(markup).toMatch(/<a[^>]*href="https:\/\/github.com\/me\/app\/pull\/3"[^>]*><svg[^>]*lucide-git-pull-request[^>]*>.*?<\/svg>Pull request #3<\/a>/)
  })

  it('names the kind of work once there is more than one', () => {
    expect(page([task(1, 'done')])).not.toContain('GitHub issues')
    const markup = page([task(1, 'done', { automation: 'small_chores' }), task(2, 'running'), task(3, 'queued', { source: 'manual', isHeld: true })])
    expect(markup).toContain('Kind of work')
    expect(groups(markup).get('Finished')).toContain('>Small chores<')
    expect(groups(markup).get('Running')).toMatch(/>GitHub issues<.*>Paused<.*>Added by you<.*You paused this kind of work/s)
  })

  it('says how a task without a pull request ended', () => {
    const finished = groups(page([task(1, 'done', { outcome: 'Review posted' }), task(2, 'done'), task(3, 'cancelled')])).get('Finished')!
    expect(finished).toContain('Review posted')
    // Once in the table and once in the list for phones.
    expect(finished.match(/No pull request/g)).toHaveLength(2)
  })

  it('says what a waiting task asks', () => {
    const markup = page([task(1, 'waiting', { reason: 'Approve the plan?\n\nprinted' })])
    expect(groups(markup).get('Needs you')).toContain('Approve the plan?')
  })

  it('puts a pull request that waits only for your merge under Needs you, and says so', () => {
    const markup = page([task(1, 'in_review', { pullRequest: 'https://github.com/me/app/pull/3', turn: { who: 'you', why: '', canMerge: true } })])
    expect([...groups(markup).keys()]).toEqual(['Needs you'])
    expect(groups(markup).get('Needs you')).toContain('You can merge the pull request')
    expect(markup).toMatch(/text-human[^>]*>1 needs you</)
  })

  it("shows each source's daily limit in the line under the title, even with no tasks", () => {
    const source = { name: 'github', title: 'GitHub issues', addedToday: 6, newTasksPerDay: 15, held: 0 } as SourceStatus
    const limited = (more: Partial<SourceStatus> = {}) => renderToStaticMarkup(<TasksPage tasks={[]} sources={[{ ...source, ...more }]} />)
    const header = /<header.*<\/header>/s.exec(limited())?.[0]
    expect(header).toContain('6 of 15 new from GitHub issues in 24h')
    expect(header).toContain('aria-label="Daily limit of GitHub issues"')
    expect(header).not.toContain('<span>Limit reached')
    expect(header).not.toMatch(/bg-changes|(bg|text)-destructive/)
    expect(limited({ addedToday: 12 })).toContain('bg-changes')
    const reached = limited({ addedToday: 15, nextAt: '2026-12-21T10:00:00.000Z' })
    expect(reached).toContain('<span>Limit reached')
    expect(reached).toContain('text-destructive')
  })

  it('shows how full the limits of the Claude plan are, and nothing without them', () => {
    const window = { limit: '5-hour', used: 0.42, resetsAt: '2026-12-21T10:00:00.000Z' } as const
    const shown = (windows?: PlanWindow[]) => renderToStaticMarkup(<TasksPage tasks={[]} sources={[]} windows={windows} />)
    expect(shown([window])).toContain('5-hour limit: 42% used, resets')
    const bar = (used: number) => /bg-(muted-foreground|changes|destructive)/.exec(shown([{ ...window, used }]))?.[1]
    expect([0.42, 0.74, 0.75, 0.89, 0.9, 1].map(bar)).toEqual(['muted-foreground', 'muted-foreground', 'changes', 'changes', 'destructive', 'destructive'])
    expect(shown([{ ...window, used: 0.8 }])).not.toContain('text-destructive')
    expect(shown([{ ...window, used: 0.93 }])).toContain('text-destructive')
    expect(shown()).not.toContain('Claude')
  })

  it('names the reviewer who wrote again after an answer of Kiln', () => {
    const why = 'maria wrote again after an answer'
    const markup = page([task(1, 'in_review', { pullRequest: 'https://github.com/me/app/pull/3', turn: { who: 'you', why, hasReturned: true } })])
    expect(groups(markup).get('Needs you')).toContain(why)
  })

  it('says which check runs, how far it is and for how long', () => {
    const currentCheck = { visit: 'build#1', command: 'npm test', place: { number: 2, of: 3 }, startedAt: new Date(Date.now() - 190_000).toISOString() }
    const plain = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(plain(page([task(1, 'running', { visit: 'build#1', currentCheck })]))).toContain('build Check 2 of 3: npm test , 3m')
    expect(plain(page([task(1, 'running', { visit: 'build#1', currentCheck: { ...currentCheck, onOldCode: true } })]))).toContain('Check 2 of 3 on the old code: npm test')
    const onTask = renderToStaticMarkup(<CheckInProgress check={{ ...currentCheck, onOldCode: true }} now={new Date(Date.parse(currentCheck.startedAt) + 192_000)} />)
    expect(plain(onTask)).toMatch(/Check 2 of 3 on the old code npm test 3m 12s .*fail without the change/)
  })
})
