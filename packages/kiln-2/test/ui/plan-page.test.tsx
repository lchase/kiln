import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Plan } from '@/pages/plan'
import { InboxPage } from '@/pages/inbox'
import type { PlannedTicket, TicketPlan, TicketPlanDetails } from '../../src/plan.js'
import type { TaskState } from '../../src/task.js'

const ticket = (key: string, blockedBy: string[] = []): PlannedTicket => ({ key, file: `${key}.md`, title: `Ticket ${key}`, text: '', blockedBy, unplaced: [] })

/** A plan where c waits for a and b. */
function page(states: Record<string, TaskState>, more: Partial<TicketPlan> = {}): string {
  const at = '2026-12-28T10:00:00.000Z'
  const details: TicketPlanDetails = {
    plan: { id: 1, repo: 'me/app', title: 'Todos', tickets: [ticket('a'), ticket('b'), ticket('c', ['a', 'b'])], leftOut: [], approved: { by: 'lawrence', at }, createdAt: at, updatedAt: at, ...more },
    order: { unclear: [], loops: [] },
    tasks: Object.fromEntries(Object.entries(states).map(([key, state], index) => [key, { id: index + 1, title: `Ticket ${key}`, state }])),
    said: { a: [], b: [], c: ['a, b'] },
    usage: { tokens: 0 },
    lost: [],
    releases: [],
    events: [],
    canCheck: false,
  }
  return renderToStaticMarkup(<Plan details={details} />)
}

describe("a plan's page", () => {
  it('says what a ticket still waits for, and what it waited for once it started', () => {
    expect(page({ a: 'in_review', b: 'in_review', c: 'blocked' })).toContain('>Waits for Ticket a, Ticket b<')
    expect(page({ a: 'done', b: 'in_review', c: 'blocked' })).toContain('>Waits for Ticket b<')
    expect(page({ a: 'done', b: 'done', c: 'running' })).toContain('>Waited for Ticket a, Ticket b<')
  })

  it('says whether it starts by itself, why not, and that it did', () => {
    const soon = page({}, { approved: undefined, start: 'alone' })
    expect(soon).toContain('This plan starts by itself soon')
    expect(soon).toContain('Not now')
    expect(page({}, { approved: undefined, start: { asks: 'It has 3 tickets.' } })).toContain('It doesn&#x27;t start by itself. It has 3 tickets.')
    expect(page({ a: 'running' }, { approved: { by: 'Kiln', at: '2026-12-28T10:00:00.000Z', byItself: true } })).toContain('Started by itself')
  })

  it('is in the Inbox once it started by itself, without counting as something that needs you', () => {
    const at = '2026-12-28T10:00:00.000Z'
    const inbox = renderToStaticMarkup(<InboxPage tasks={[]} plans={[{ id: 1, repo: 'me/app', title: 'Todos', createdAt: at, updatedAt: at, tickets: 3, isApproved: true, isPaused: false, isEnded: false, taskIds: [], startedAlone: at }]} />)
    expect(inbox).toContain('Started by itself')
    expect(inbox).toContain('Nothing needs you')
  })
})
