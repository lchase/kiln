import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PastTaskList, SetList, TaskPicker } from '@/pages/sets'
import type { PastTaskSetNow } from '../../src/past-tasks.js'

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
})
