import type { PlanOrder, TicketPlan, UnclearTicket } from '../plan.js'
import { findLoop, loopLabel } from '../run/blockers.js'
import { isFinal, keyLabel, type TaskStore } from '../store.js'
import { namesBlockers } from './markdown.js'

/** Whether every ticket says what it waits for, and it can come to an end. Kiln only reports what isn't clear, and never
 * guesses. With `skipsLost`, a blocker that was rejected or cancelled is fine here. */
export function checkOrder({ tickets, waitsForNothing = [] }: TicketPlan, store: TaskStore, { skipsLost = false } = {}): PlanOrder {
  const unclear = tickets.flatMap(({ key, file, title, text, blockedBy, unplaced, linked, refused }): UnclearTicket[] => {
    if (refused) return [{ key, file, title, why: [refused], saysNothing: false }]
    const saysNothing = !linked && !namesBlockers(text) && !waitsForNothing.includes(key)
    const lost = skipsLost ? [] : blockedBy.flatMap((other) => {
      const task = store.byKey(other)
      return task && isFinal(task.state) && task.state !== 'done' ? [`It waits for ${keyLabel(other)}, whose task was ${task.state}`] : []
    })
    const why = [
      ...(saysNothing ? ["It doesn't say what it waits for"] : []),
      ...unplaced.map(({ words, why }) => `It says it is blocked by "${words}". ${why}`),
      ...lost,
    ]
    return why.length > 0 ? [{ key, file, title, why, saysNothing }] : []
  })

  // What Kiln already has outside the plan can wait for a ticket of it.
  const waiting = new Map(store.inState('blocked').map((task) => [task.dedupeKey, task.blockedBy]))
  for (const { key, blockedBy } of tickets) waiting.set(key, blockedBy)
  const loops = new Map<string, string>()
  for (const { key } of tickets) {
    const loop = findLoop(key, waiting)
    if (loop) loops.set([...new Set(loop)].sort().join('\n'), loopLabel(loop))
  }
  return { unclear, loops: [...loops.values()] }
}
