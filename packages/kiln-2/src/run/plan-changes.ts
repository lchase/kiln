import { asPlan, missingReleases, PlanRefusedError, stepsOf, whyNotClear, type AwaitedRelease, type LostBlocker, type NextTickets, type NewTicketPlan, type PlanChanges, type PlannedTicket, type TicketPlan } from '../plan.js'
import { checkOrder } from '../sources/order.js'
import { isFinal, keyLabel, type NewTask, type Task, type TaskStore } from '../store.js'
import { lookAtBlockers } from './blockers.js'
import type { TaskRunner } from './runner.js'

/** Work on it began, so what its file says about others no longer counts. */
export const hasStarted = (task: Task | undefined): boolean => task !== undefined && (task.factoryVersion !== undefined || task.state === 'running' || isFinal(task.state))

/** Its ticket lacks something, so it is checked again once that changes. */
const waitsForTicket = (task: Task | undefined, store: TaskStore): boolean =>
  task?.state === 'waiting' && store.history(task.id).findLast(({ type }) => type !== 'state')?.type === 'ticket.unready'

/** The tickets as the files have them now, for a plan that runs. A file whose title changed is still the same ticket, and keeps its key.
 * For another repository, it is another ticket. */
export function nextTickets(plan: TicketPlan, { title, tickets, leftOut }: NewTicketPlan): NextTickets {
  const known = new Set(plan.tickets.map(({ key }) => key))
  const given = new Set(tickets.map(({ key }) => key))
  const renamed = new Map(
    tickets.flatMap(({ key, file, repo }) => {
      const before = known.has(key) ? undefined : plan.tickets.find((ticket) => ticket.file === file && ticket.repo === repo && !given.has(ticket.key))
      return before ? [[key, before.key] as const] : []
    }),
  )
  const keyOf = (key: string) => renamed.get(key) ?? key
  const next = tickets.map((ticket) => ({ ...ticket, key: keyOf(ticket.key), blockedBy: ticket.blockedBy.map(keyOf), ...(ticket.needsRelease ? { needsRelease: ticket.needsRelease.map(keyOf) } : {}) }))
  // Your answer was about what the ticket said then.
  const isAsBefore = (key: string) => next.find((ticket) => ticket.key === key)?.text === plan.tickets.find((ticket) => ticket.key === key)?.text
  return { title, tickets: next, leftOut, waitsForNothing: (plan.waitsForNothing ?? []).filter(isAsBefore), at: new Date().toISOString() }
}

/** Throws when the factory doesn't have the ticket's repository any more. */
export function taskFor(plan: TicketPlan, { key, title, text, url, repo = plan.repo }: PlannedTicket, blockedBy: string[], { store, runner }: { store: TaskStore; runner: Pick<TaskRunner, 'factoryFor'> }): NewTask {
  const source = plan.source?.name ?? 'markdown'
  const missing = missingReleases(plan, key)
  const automation = plan.source?.automation
  return { source, automation, dedupeKey: key, repo, title, text, url, workflow: runner.factoryFor(repo, automation).name, blockedBy: blockedBy.filter((other) => store.byKey(other)?.state !== 'done' || missing.includes(other)) }
}

/** Whether the tickets say something else than the plan. */
export const isNew = (plan: TicketPlan, next: NextTickets): boolean => JSON.stringify(plan.tickets.filter(({ dropped }) => !dropped)) !== JSON.stringify(next.tickets)

/** What the files of a running plan say now that the plan doesn't. Undefined when that is nothing, or you answered it. */
export function changesOf(plan: TicketPlan, store: TaskStore): PlanChanges | undefined {
  const { next } = plan
  if (!next || plan.ended) return undefined
  const started = (key: string) => hasStarted(store.byKey(key))
  const before = new Map(plan.tickets.map((ticket) => [ticket.key, ticket]))
  const now = new Set(next.tickets.map(({ key }) => key))
  const added = next.tickets.filter(({ key }) => !before.has(key))
  const changed = next.tickets.flatMap((ticket) => {
    const old = before.get(ticket.key)
    if (!old) return []
    const hasNewOrder = JSON.stringify([old.blockedBy, old.needsRelease]) !== JSON.stringify([ticket.blockedBy, ticket.needsRelease])
    if (!hasNewOrder && old.title === ticket.title && old.text === ticket.text && !old.dropped) return []
    return [{ ticket, hasNewOrder, hasStarted: started(ticket.key), ...(waitsForTicket(store.byKey(ticket.key), store) ? { isChecked: true as const } : {}) }]
  })
  const dropped = plan.tickets.filter(({ key, dropped }) => !dropped && !now.has(key)).map((ticket) => ({ ticket, hasStarted: started(ticket.key) }))

  // What has started waits for nothing any more. A blocker that came to nothing is a question of its own.
  const order = checkOrder({ ...asPlan(plan, next), tickets: next.tickets.filter(({ key }) => !started(key) || !before.has(key)) }, store, { skipsLost: true })
  for (const { key, file, title } of added) {
    const task = store.byKey(key)
    if (task && isFinal(task.state) && task.state !== 'done') order.unclear.push({ key, file, title, why: [`Its task ${task.id} was ${task.state} and can't start again. ${plan.source ? 'Open a new issue for it' : 'Give the file another name'}`], saysNothing: false })
  }
  return { added, changed, dropped, order }
}

/** Whether this ticket has to wait until you answered what changed. */
export function isInQuestion({ key }: Pick<PlannedTicket, 'key'>, changes: PlanChanges): boolean {
  return [...changes.changed, ...changes.dropped].some((change) => change.ticket.key === key && !change.hasStarted)
}

/** Does what the files say now. Tasks at work keep what they were given. `seen` says which change you saw. */
export function takeOverChanges(id: number, { seen, by }: { seen: string; by: string }, { store, runner }: { store: TaskStore; runner: TaskRunner }): void {
  const plan = store.plan(id)
  const changes = plan && changesOf(plan, store)
  if (!plan?.next || !changes) throw new PlanRefusedError('There is nothing to take over any more')
  if (plan.next.at !== seen) throw new PlanRefusedError('The tickets have changed again since you looked. Look at it again')
  const problem = whyNotClear(changes.order)
  if (problem) throw new PlanRefusedError(`${problem}. Nothing was taken over`)
  const waived = new Set(plan.waived ?? [])
  const blockersOf = ({ blockedBy }: PlannedTicket) => blockedBy.filter((key) => !waived.has(key))

  // Throws when the factory doesn't have one of them any more, before anything is changed.
  for (const { repo = plan.repo } of changes.added) runner.factoryFor(repo)

  const nextPlan = asPlan(plan, plan.next)
  // Until the plan itself is saved, these tasks don't start, and all of this can be done once more.
  for (const { ticket } of changes.changed) {
    const task = store.byKey(ticket.key)
    if (!task) continue
    const { title, text } = ticket
    if (hasStarted(task)) runner.changeTicket(task.id, { title, text })
    else store.record(task.id, { title, text, ...lookAtBlockers(blockersOf(ticket).map((key) => ({ key, state: 'open' })), (key) => store.byKey(key), { missing: missingReleases(nextPlan, ticket.key), doneOutside: plan.doneOutside }) })
  }
  for (const { ticket, hasStarted: goesOn } of changes.dropped) {
    const task = store.byKey(ticket.key)
    if (task && !goesOn) store.record(task.id, { state: 'cancelled', reason: 'Its ticket was taken out of the plan' })
  }

  const kept = changes.dropped.filter((change) => change.hasStarted).map(({ ticket }) => ({ ...ticket, dropped: true as const }))
  const gone = plan.tickets.filter(({ key, dropped }) => dropped && !plan.next!.tickets.some((ticket) => ticket.key === key))
  const now = asPlan(plan, { ...plan.next, tickets: [...plan.next.tickets, ...kept, ...gone] })
  const isNewTicket = new Set(changes.added.map(({ key }) => key))
  const tasks = stepsOf(now, {}).flatMap(({ tickets }) => tickets).filter(({ key }) => isNewTicket.has(key)).map((ticket) => taskFor(now, ticket, blockersOf(ticket), { store, runner }))
  const { title, tickets, leftOut, waitsForNothing } = now
  store.updatePlan(id, { title, tickets, leftOut, waitsForNothing, next: undefined }, { what: 'took over changes in its tickets', by }, tasks)
  runner.wake()
}

/** The plan goes on as it was. */
export function leaveChanges(id: number, by: string, store: TaskStore): void {
  if (!store.plan(id)?.next) throw new PlanRefusedError('There is nothing to take over any more')
  store.updatePlan(id, { next: undefined }, { what: 'was left as it was, without the changes in its tickets', by })
}

/** What came to nothing, although tickets of this plan still wait for it. */
export function lostIn(plan: TicketPlan, store: TaskStore): LostBlocker[] {
  if (!plan.approved || plan.ended) return []
  const waiting = plan.tickets.flatMap((ticket) => {
    const task = store.byKey(ticket.key)
    return task?.state === 'blocked' ? [{ ticket, task }] : []
  })
  const found = new Map<string, LostBlocker>()
  for (const key of new Set(waiting.flatMap(({ task }) => task.blockedBy))) {
    const blocker = store.byKey(key)
    if (!blocker || !isFinal(blocker.state) || blocker.state === 'done') continue
    const behind = new Set([key])
    for (let size = 0; size !== behind.size; ) {
      size = behind.size
      for (const { ticket, task } of waiting) if (task.blockedBy.some((other) => behind.has(other))) behind.add(ticket.key)
    }
    const { id, title, state, reason } = blocker
    const direct = waiting.filter(({ task }) => task.blockedBy.includes(key)).map(({ ticket }) => ticket.key)
    found.set(key, { key, task: { id, title, state, reason }, direct, behind: waiting.map(({ ticket }) => ticket.key).filter((other) => behind.has(other)) })
  }
  return [...found.values()]
}

/** What is merged, although tickets of this plan still wait for its release. */
export function releasesIn(plan: TicketPlan, store: TaskStore): AwaitedRelease[] {
  if (!plan.approved || plan.ended) return []
  const found = new Map<string, AwaitedRelease>()
  for (const { key } of plan.tickets) {
    const task = store.byKey(key)
    if (task?.state !== 'blocked') continue
    for (const other of missingReleases(plan, key)) {
      const blocker = store.byKey(other)
      if (!task.blockedBy.includes(other) || !(blocker ? blocker.state === 'done' : plan.doneOutside?.includes(other))) continue
      const awaited = found.get(other) ?? { key: other, title: blocker?.title ?? keyLabel(other), behind: [] }
      found.set(other, { ...awaited, behind: [...awaited.behind, key] })
    }
  }
  return [...found.values()]
}

/** You say that a release is out. That counts for every plan that asks for it now. */
export function answerRelease(id: number, { blocker, version, by }: { blocker: string; version?: string; by: string }, { store, runner }: { store: TaskStore; runner: TaskRunner }): void {
  const asks = (plan: TicketPlan) => releasesIn(plan, store).find(({ key }) => key === blocker)
  const plan = store.plan(id)
  if (!plan || !asks(plan)) throw new PlanRefusedError('Nothing waits for that release any more')
  const said = version?.replace(/\s+/g, ' ').trim() || undefined
  for (const one of store.plans()) {
    const release = asks(one)
    if (!release) continue
    const now = { by, at: new Date().toISOString(), ...(said ? { version: said } : {}) }
    store.updatePlan(one.id, { releases: { ...one.releases, [blocker]: now } }, { what: `has the release of "${release.title}"${said ? ` (${said})` : ''}, confirmed`, by })
  }
  runner.wake()
}

/** For the agents of a task: the releases that it waited for. */
export function releasesFor(plan: TicketPlan | undefined, key: string, store: TaskStore): string[] {
  const ticket = plan?.tickets.find((one) => one.key === key)
  return (ticket?.needsRelease ?? []).flatMap((other) => {
    const release = plan?.releases?.[other]
    const task = store.byKey(other)
    return release ? [`"${task?.title ?? keyLabel(other)}"${task ? ` in ${task.repo}` : ''}: ${release.version ?? 'no version was noted'}`] : []
  })
}

/** Answers for everything behind a blocker that came to nothing: go on without it, or cancel it too. */
export function answerLost(id: number, { blocker, answer, by }: { blocker: string; answer: 'go on' | 'cancel'; by: string }, { store, runner }: { store: TaskStore; runner: TaskRunner }): void {
  const plan = store.plan(id)
  const lost = plan && lostIn(plan, store).find(({ key }) => key === blocker)
  if (!plan || !lost) throw new PlanRefusedError('Nothing waits for that any more')
  const taskOf = (key: string) => store.byKey(key)!
  const { title } = lost.task
  if (answer === 'cancel') {
    // From the end, so that a stop halfway leaves the question open for the rest.
    for (const key of lost.behind.filter((other) => !lost.direct.includes(other))) store.record(taskOf(key).id, { state: 'cancelled', reason: `It waited for "${title}", which came to nothing` })
    for (const key of lost.direct) store.record(taskOf(key).id, { state: 'cancelled', reason: `It waited for "${title}", which came to nothing` })
    store.updatePlan(id, {}, { what: `lost everything that waited for "${title}"`, by })
  } else {
    store.updatePlan(id, { waived: [...(plan.waived ?? []), blocker] }, { what: `goes on without "${title}"`, by })
    for (const key of lost.direct) {
      const task = taskOf(key)
      const blockers = task.blockedBy.filter((other) => other !== blocker).map((other) => ({ key: other, state: 'open' as const }))
      const change = lookAtBlockers(blockers, (other) => store.byKey(other), { missing: missingReleases(plan, key), doneOutside: plan.doneOutside })
      // Another one can have come to nothing too. That is the next question.
      store.record(task.id, change.state === 'stuck' ? { ...change, state: 'blocked' } : change)
    }
  }
  runner.wake()
}
