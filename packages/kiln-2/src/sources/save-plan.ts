import { isNew, nextTickets } from '../run/plan-changes.js'
import type { AddedPlan, NewTicketPlan, TicketPlan } from '../plan.js'
import type { TaskStore } from '../store.js'
import { FileRefusedError } from './markdown.js'
import { checkOrder } from './order.js'

/** Saves a plan as its source has it now. `before` is what Kiln had of it. Nothing starts. */
export function savePlan(plan: NewTicketPlan, before: TicketPlan | undefined, store: TaskStore): AddedPlan {
  const answer = (saved: TicketPlan, result: AddedPlan['result']): AddedPlan => ({ plan: saved, order: checkOrder(saved, store), result })
  if (!before) return answer(store.addPlan(plan), 'added')
  if (before.approved) return answer(...changeRunning(before, plan, store))

  const { title, tickets, leftOut, waitsForNothing = [], checks = {}, shown, start } = before
  const path = plan.path ?? before.path
  const isSame = JSON.stringify([title, tickets, leftOut]) === JSON.stringify([plan.title, plan.tickets, plan.leftOut])
  if (isSame && path === before.path) return answer(before, 'already added')
  // Your answer was about what the ticket said then.
  const kept = waitsForNothing.filter((key) => textOf(plan, key) === textOf(before, key))
  // What an agent said also depends on what comes first.
  const heldChecks = Object.fromEntries(Object.entries(checks).filter(([key]) => wholeOf(plan, key) === wholeOf(before, key)))
  return answer(store.changePlan(before.id, { ...plan, path, shown, waitsForNothing: kept, checks: heldChecks, ...(isSame ? { later: before.later } : {}), ...(isSame || (typeof start === 'object' && start.byYou) ? { start } : {}) }), isSame ? 'already added' : 'changed')
}

/** A plan that you approved keeps its tickets, and holds what they say now until you agree. */
function changeRunning(before: TicketPlan, plan: NewTicketPlan, store: TaskStore): [TicketPlan, AddedPlan['result']] {
  const { id: _, createdAt: __, updatedAt: ___, ...content } = before
  const next = nextTickets(before, plan)
  const isChanged = isNew(before, next)
  if (isChanged && before.ended) throw new FileRefusedError(`Plan ${before.id} (${before.title}) was ended. Remove it first, or put new tickets into another folder`)
  const isKnown = isChanged ? before.next !== undefined && JSON.stringify(before.next.tickets) === JSON.stringify(next.tickets) : before.next === undefined
  // No task depends on these, so there is nothing to ask.
  const { title, leftOut, path = before.path } = plan
  if (isKnown && JSON.stringify([path, title, leftOut]) === JSON.stringify([before.path, before.title, before.leftOut])) return [before, 'already added']
  const saved = store.changePlan(before.id, { ...content, path, title, leftOut, ...(isKnown ? {} : { next: isChanged ? next : undefined }) })
  return [saved, isKnown ? 'already added' : 'changed']
}

const textOf = ({ tickets }: NewTicketPlan, key: string) => tickets.find((ticket) => ticket.key === key)?.text

/** A ticket with what comes right before it. */
const wholeOf = (plan: NewTicketPlan, key: string) => JSON.stringify([textOf(plan, key), plan.tickets.find((ticket) => ticket.key === key)?.blockedBy.map((other) => [other, textOf(plan, other)])])
