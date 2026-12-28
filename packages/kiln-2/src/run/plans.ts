import { isClear, stepsOf, whyNotClear, type TicketPlan } from '../plan.js'
import { checkOrder } from '../sources/order.js'
import type { Task, TaskStore } from '../store.js'
import type { TaskRunner } from './runner.js'

/** Why a plan can't be approved now, in words for the person who tried. */
export class PlanRefusedError extends Error {
  override name = 'PlanRefusedError'
}

/**
 * Turns every ticket of the plan into a task, all or none. Tasks that wait for
 * others are blocked, and start as any blocked task does. `seen` is the plan's
 * `updatedAt` as you saw it, so you never approve something else.
 */
export function approvePlan(id: number, { seen, by }: { seen: string; by: string }, { store, runner }: { store: TaskStore; runner: TaskRunner }): TicketPlan {
  const plan = store.plan(id)
  if (!plan) throw new PlanRefusedError(`There is no plan ${id}`)
  if (plan.approved) throw new PlanRefusedError(`${plan.approved.by} already approved this plan`)
  if (plan.updatedAt !== seen) throw new PlanRefusedError('The plan has changed since you looked at it. Look at it again')
  const order = checkOrder(plan, store)
  if (!isClear(order)) throw new PlanRefusedError(`${whyNotClear(order)}. Nothing has started`)
  // Throws when the factory doesn't have the repository any more.
  const workflow = runner.factoryFor(plan.repo).name

  const tasks: Record<string, Task> = {}
  for (const key of plan.tickets.flatMap((ticket) => [ticket.key, ...ticket.blockedBy])) {
    const task = store.byKey(key)
    if (task) tasks[key] = task
  }
  // In the order in which they can start, as queued tasks start by their number.
  const inOrder = stepsOf(plan, tasks).flatMap(({ tickets }) => tickets)
  const approved = store.approvePlan(
    id,
    by,
    inOrder.map(({ key, title, text, blockedBy }) => ({
      source: 'markdown',
      dedupeKey: key,
      repo: plan.repo,
      title,
      text,
      workflow,
      blockedBy: blockedBy.filter((other) => tasks[other]?.state !== 'done'),
    })),
  )
  runner.wake()
  return approved
}
