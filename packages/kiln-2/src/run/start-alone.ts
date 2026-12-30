import { isClear, type TicketPlan } from '../plan.js'
import { checkOrder } from '../sources/order.js'
import type { TaskStore } from '../store.js'
import { approvePlan } from './plans.js'
import type { TaskRunner } from './runner.js'

/** When plans of one source may start without you. */
export interface StartRule {
  /** The most tickets that such a plan can have. Without this, every plan asks. */
  upTo?: number
  /** How many tasks the source may still add today. Without this, there is no limit. */
  left?: () => number
  /** You paused this kind of work, or it is turned off. */
  isOff?: boolean
}

/** Why you have to look at this plan before it starts, as a sentence. Undefined when it can start by itself. */
export function whyAsks(plan: TicketPlan, { upTo = 0, left, isOff = false }: StartRule, store: TaskStore): string | undefined {
  if (typeof plan.start === 'object' && plan.start.byYou) return plan.start.asks
  if (!isClear(checkOrder(plan, store))) return "Its order isn't clear."
  if (plan.waitsForNothing?.length) return 'You filled in a part of its order yourself.'
  const { length } = plan.tickets
  if (length > upTo) return `It has ${length} tickets, and plans start by themselves with up to ${upTo}.`
  if (isOff) return 'This kind of work is paused or turned off.'
  const news = plan.tickets.filter(({ key }) => !store.byKey(key)).length
  const open = left?.() ?? Infinity
  return news > open ? `It would add ${news === 1 ? '1 task' : `${news} tasks`}, and the daily limit leaves room for ${Math.max(0, open)}.` : undefined
}

/** Notes whether the plan starts by itself, after it was added or changed. Nothing starts yet. Gives the plan with that in it. */
export function decideStart(plan: TicketPlan, rule: StartRule, store: TaskStore): TicketPlan {
  if (plan.approved || (typeof plan.start === 'object' && plan.start.byYou)) return plan
  const asks = whyAsks(plan, rule, store)
  store.notePlan(plan.id, { start: rule.upTo === undefined ? undefined : asks === undefined ? 'alone' : { asks } })
  return store.plan(plan.id)!
}

/** Starts a plan that needs nobody's look. One that can't start asks you instead, and says why. */
export function startAlone(plan: TicketPlan, { store, runner }: { store: TaskStore; runner: Pick<TaskRunner, 'factoryFor' | 'wake'> }): TicketPlan {
  try {
    return approvePlan(plan.id, { seen: plan.updatedAt, by: 'Kiln', byItself: true }, { store, runner })
  } catch (err) {
    store.notePlan(plan.id, { start: { asks: `It couldn't start by itself: ${err instanceof Error ? err.message : String(err)}.` } })
    return store.plan(plan.id)!
  }
}
