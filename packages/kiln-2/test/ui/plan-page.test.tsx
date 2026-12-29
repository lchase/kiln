import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Plan } from '@/pages/plan'
import type { PlannedTicket, TicketPlanDetails } from '../../src/plan.js'
import type { TaskState } from '../../src/task.js'

const ticket = (key: string, blockedBy: string[] = []): PlannedTicket => ({ key, file: `${key}.md`, title: `Ticket ${key}`, text: '', blockedBy, unplaced: [] })

/** A plan where c waits for a and b. */
function page(states: Record<string, TaskState>): string {
  const at = '2026-12-28T10:00:00.000Z'
  const details: TicketPlanDetails = {
    plan: { id: 1, repo: 'me/app', title: 'Todos', tickets: [ticket('a'), ticket('b'), ticket('c', ['a', 'b'])], leftOut: [], approved: { by: 'lawrence', at }, createdAt: at, updatedAt: at },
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
})
