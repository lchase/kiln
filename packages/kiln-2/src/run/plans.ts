import { asksOf, isClear, PlanRefusedError, stepsOf, whyNotClear, type PlanEvent, type TicketPlan } from '../plan.js'
import { changesOf, isInQuestion, lostIn, releasesIn, taskFor } from './plan-changes.js'
import { checkOrder } from '../sources/order.js'
import { isFinal, type Progress, type Task, type TaskStore } from '../store.js'
import type { TaskRunner } from './runner.js'

/**
 * Turns every ticket of the plan into a task, all or none. Tasks that wait for
 * others are blocked, and start as any blocked task does. `seen` is the plan's
 * `updatedAt` as you saw it, so you never approve something else.
 */
export function approvePlan(id: number, { seen, by, spendLimit }: { seen: string; by: string; spendLimit?: number }, { store, runner }: { store: TaskStore; runner: TaskRunner }): TicketPlan {
  const plan = store.plan(id)
  if (!plan) throw new PlanRefusedError(`There is no plan ${id}`)
  if (plan.approved) throw new PlanRefusedError(`${plan.approved.by} already approved this plan`)
  if (plan.updatedAt !== seen) throw new PlanRefusedError('The plan has changed since you looked at it. Look at it again')
  const order = checkOrder(plan, store)
  if (!isClear(order)) throw new PlanRefusedError(`${whyNotClear(order)}. Nothing has started`)

  const tasks: Record<string, Task> = {}
  for (const key of plan.tickets.flatMap((ticket) => [ticket.key, ...ticket.blockedBy])) {
    const task = store.byKey(key)
    if (task) tasks[key] = task
  }
  // In the order in which they can start, as queued tasks start by their number.
  const inOrder = stepsOf(plan, tasks).flatMap(({ tickets }) => tickets)
  const approved = store.approvePlan(
    id,
    { by, spendLimit },
    inOrder.map((ticket) => taskFor(plan, ticket, ticket.blockedBy, { store, runner })),
  )
  runner.wake()
  return approved
}

/** The plan that this task is a ticket of, once you approved it. */
export const planOf = (task: Pick<Task, 'dedupeKey'>, plans: TicketPlan[]): TicketPlan | undefined =>
  plans.find(({ approved, tickets }) => approved && tickets.some(({ key }) => key === task.dedupeKey))

/** Why no agent may start for a task of this plan now. A plan that has just used up its spending limit is paused by this. */
export function whyHeld({ id }: TicketPlan, store: TaskStore): string | undefined {
  const plan = store.plan(id)
  // What is left of a plan that you ended has a pull request, and goes on by itself.
  if (!plan || plan.ended) return undefined
  if (isFinished(plan, store)) {
    // Otherwise it would ask for more money that nothing needs.
    if (plan.paused) store.updatePlan(id, { paused: undefined }, { what: 'has nothing left to do, so it is no longer paused' })
    return undefined
  }
  if (plan.paused) return heldReason(plan)
  if (!isOverLimit(plan, store)) return undefined
  return heldReason(store.updatePlan(id, { paused: { why: 'limit', at: new Date().toISOString() } }, { what: 'reached its limit' }))
}

/** The keys of tickets that don't start before you answered what changed in the files. */
export function waitsForAnswer(plan: TicketPlan, store: TaskStore): string[] {
  const changes = plan.approved && changesOf(plan, store)
  return changes ? plan.tickets.filter((ticket) => isInQuestion(ticket, changes)).map(({ key }) => key) : []
}

const isFinished = ({ tickets }: TicketPlan, store: TaskStore) => tickets.every(({ key }) => isFinal(store.byKey(key)?.state ?? 'queued'))

const heldReason = ({ title, paused }: TicketPlan) => (paused?.why === 'limit' ? `The plan "${title}" reached its spending limit` : `The plan "${title}" is paused`)

const isOverLimit = (plan: TicketPlan, store: TaskStore) => plan.spendLimit !== undefined && (store.planUsage(plan).usd ?? 0) >= plan.spendLimit

function running(id: number, store: TaskStore): TicketPlan {
  const plan = store.plan(id)
  if (!plan) throw new PlanRefusedError(`There is no plan ${id}`)
  if (!plan.approved) throw new PlanRefusedError("This plan hasn't started")
  if (plan.ended) throw new PlanRefusedError('This plan was ended')
  if (isFinished(plan, store)) throw new PlanRefusedError('This plan is finished')
  return plan
}

/** Stages that run go on to their end, and none starts after that. */
export function pausePlan(id: number, by: string, store: TaskStore): void {
  if (running(id, store).paused) throw new PlanRefusedError('This plan is paused already')
  store.updatePlan(id, { paused: { why: 'you', by, at: new Date().toISOString() } }, { what: 'paused', by })
}

export function resumePlan(id: number, by: string, store: TaskStore): void {
  const plan = running(id, store)
  if (!plan.paused) throw new PlanRefusedError("This plan isn't paused")
  if (isOverLimit(plan, store)) throw new PlanRefusedError('This plan has used up its spending limit. Raise the limit or remove it')
  store.updatePlan(id, { paused: undefined }, { what: 'went on', by })
}

/** Without `usd`, there is no limit any more. A plan that only waited for this goes on. */
export function limitPlan(id: number, usd: number | undefined, by: string, store: TaskStore): void {
  const plan = running(id, store)
  const goesOn = plan.paused?.why === 'limit' && !isOverLimit({ ...plan, spendLimit: usd }, store)
  store.updatePlan(id, { spendLimit: usd, ...(goesOn ? { paused: undefined } : {}) }, { what: usd === undefined ? 'was freed of its spending limit' : `was given a spending limit of $${usd.toFixed(2)}`, by })
}

/** The runner then cancels what `endsWith` names. */
export function endPlan(id: number, by: string, store: TaskStore): void {
  running(id, store)
  store.updatePlan(id, { ended: { by, at: new Date().toISOString() }, paused: undefined }, { what: 'was ended', by })
}

/** The tasks that end together with their plan. One with a pull request goes on until you merge or close that. */
export const endsWith = ({ tickets }: TicketPlan, store: TaskStore): Task[] =>
  tickets.flatMap(({ key }) => store.byKey(key) ?? []).filter((task) => !isFinal(task.state) && task.pullRequest === undefined)

/** What happened in a plan that matters to all of it, the newest first. */
export function planEvents(plan: TicketPlan, store: TaskStore): PlanEvent[] {
  const own = (plan.log ?? []).map(({ at, by, what }): PlanEvent => ({ at, text: `The plan ${what}`, by }))
  const ofTasks = plan.tickets.flatMap(({ key }): PlanEvent[] => {
    const task = store.byKey(key)
    if (!task) return []
    let hasStarted = false
    return store.history(task.id).flatMap((entry): PlanEvent[] => {
      const event = (text: string): PlanEvent[] => [{ at: entry.at, text, task: { id: task.id, title: task.title } }]
      if (entry.type === 'pull_request.opened') return event('Its pull request was opened')
      if (entry.type === 'pull_request.closed') return event('Its pull request was closed without a merge')
      if (entry.type !== 'state') return []
      if (entry.to === 'running' && !hasStarted) {
        hasStarted = true
        return event('Started')
      }
      if (entry.to === 'done') return event(task.pullRequest ? 'Merged' : 'Done')
      if (entry.to === 'stuck' || entry.to === 'failed') return event(entry.to === 'stuck' ? 'Got stuck' : 'Failed')
      return entry.to === 'cancelled' ? event('Cancelled') : []
    })
  })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  // Newest first. In the same millisecond, what the plan did comes before what it made its tasks do, such as starting.
=======
  // Newest first. What the plan did comes before what its tasks did at the same moment, so it
  // goes last among them.
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
  return [...ofTasks, ...own].sort((a, b) => b.at.localeCompare(a.at))
}

/** What the source of a plan shows for it as a whole. */
export function planProgress(plan: TicketPlan, store: TaskStore): Progress | undefined {
  if (plan.ended) return undefined
  const asks = asksOf(plan, checkOrder(plan, store), { lost: lostIn(plan, store), releases: releasesIn(plan, store) }) !== undefined
  if (!plan.approved) return asks ? 'needs you' : undefined
  const tasks = plan.tickets.flatMap(({ key }) => store.byKey(key) ?? [])
  if (tasks.every(({ state }) => isFinal(state))) return tasks.some(({ state }) => state === 'done') ? 'done' : undefined
  const now = new Set(tasks.map(({ id }) => store.progressOf(id)))
  if (asks || now.has('needs you')) return 'needs you'
  return now.has('in review') && !now.has('started') ? 'in review' : 'started'
}
