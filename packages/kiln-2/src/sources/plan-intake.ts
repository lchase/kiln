import { isFinal, keyLabel, type SkippedItem, type TaskStore } from '../store.js'
import type { NewTicketPlan, PlannedTicket, TicketPlan } from '../plan.js'
import { decideStart, startAlone, whyAsks, type StartRule } from '../run/start-alone.js'
import { hasStarted } from '../run/plan-changes.js'
import type { TaskRunner } from '../run/runner.js'
import { savePlan } from './save-plan.js'
import { SourceDownError, type ReadyItem, type Source, type SourcePart, type SourcePlan } from './source.js'

/** Sub-issues and their links are made one after the other, so a plan that is still being written isn't started half. */
const UNCHANGED_FOR_MS = 2 * 60_000

interface Setting {
  store: TaskStore
  runner: Pick<TaskRunner, 'waitingForTicket' | 'wake' | 'factoryFor'>
  /** When a plan may start by itself. */
  rule?: StartRule
  now?: () => Date
  repositories: string[]
  signal: AbortSignal
}

/**
 * Saves every ready item that has parts as a plan, and keeps the plans that
 * are saved up to date. Only those of one kind of work. Gives what went wrong, and which items are no plan now.
 */
export async function takeInPlans(source: Source, items: ReadyItem[], setting: Setting, automation?: string): Promise<{ problems: string[]; skipped: SkippedItem[] }> {
  const { store, runner, signal, rule = {}, now: clock = () => new Date() } = setting
  const problems: string[] = []
  const skipped: SkippedItem[] = []
  const all = store.plans().filter((plan) => plan.source?.name === source.name)
  const saved = new Map(all.flatMap((plan) => (plan.source && plan.source.automation === automation ? [[plan.source.key, plan] as const] : [])))
  const taken = new Set(all.map((plan) => plan.source?.key))
  // One that was a task before it had parts goes on as that.
  const fresh = items.filter(({ key, isPlan }) => isPlan && !taken.has(key) && !store.byKey(`${source.name}:${key}`))
  for (const key of source.readPlan ? [...saved.keys(), ...fresh.map((item) => item.key)] : []) {
    const before = saved.get(key)
    if (before?.ended && before.source?.isGone) continue
    try {
      const read = await source.readPlan!(key, setting.repositories, signal)
      if (signal.aborted) break
      const reason = read && !read.skip && !before?.approved && !read.parts.some(({ state }) => state === 'open') ? 'All its sub-issues are closed, so nothing is left to build. Close it, or add what is missing' : read?.skip
      if (read && reason) skipped.push({ key, title: read.title, url: read.url, reason })
      if (read && !reason) {
        if (before?.source?.isGone) store.notePlan(before.id, { source: { ...before.source, isGone: undefined } })
        if (before?.ended) continue
        const now = before && store.plan(before.id)
        // You can have removed it meanwhile.
        if (before && !now) continue
        const { plan, result } = savePlan(store.cleanAll(toPlan(source, read, now, setting, automation)), now, store)
        // Stops agents that read what a ticket said before.
        if (result === 'changed') runner.wake()
        // One that already waited for you when you allowed this goes on waiting.
        if (result !== 'already added' || (plan.start === 'alone' && whyAsks(plan, rule, store) !== undefined)) decideStart(plan, rule, store)
        else if (!plan.approved && plan.start === 'alone' && clock().getTime() - Date.parse(plan.updatedAt) >= UNCHANGED_FOR_MS) startAlone(plan, { store, runner })
      } else if (before && !before.approved) {
        // It was taken back before anything started.
        if (before.shown) await source.report?.send(key, undefined, signal)
        if (signal.aborted) break
        if (!store.plan(before.id)?.approved) store.removePlan(before.id)
        runner.wake()
      } else if (before?.source && !before.source.isGone) store.notePlan(before.id, { source: { ...before.source, isGone: true } })
    } catch (err) {
      if (signal.aborted) break
      if (err instanceof SourceDownError) throw err
      problems.push(`${key}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { problems, skipped }
}

/** The plan as the source has it now. In one that runs, tickets that work has begun on stay as they are. */
function toPlan(source: Source, read: SourcePlan, before: TicketPlan | undefined, { store, runner, repositories }: Setting, automation?: string): NewTicketPlan {
  // Repository names can be written in more than one way. The factory's is the one that tasks have.
  const repoOf = (repo: string) => repositories.find((other) => other.toLowerCase() === repo.toLowerCase()) ?? repo
  const nameOf = (key: string) => {
    const [repo = '', number] = key.split('#')
    return `${source.name}:${number === undefined ? key : `${repoOf(repo)}#${number}`}`
  }
  const labelOf = (key: string) => keyLabel(key).replace(`${read.repo}#`, '#')

  const old = new Map(before?.approved ? before.tickets.map((ticket) => [ticket.key, ticket]) : [])
  const waitingForTicket = new Set(runner.waitingForTicket(source.name).map(({ dedupeKey }) => dedupeKey))
  const hasBegun = ({ key, dropped }: PlannedTicket) => !dropped && hasStarted(store.byKey(key)) && !waitingForTicket.has(key)
  const parts = new Map(read.parts.map((part) => [nameOf(part.key), part]))
  // In the order they had, so that sorting them anew is no change.
  const keys = [...new Set([...old.keys(), ...parts.keys()])].filter((key) => {
    const ticket = old.get(key)
    return (ticket && hasBegun(ticket)) || parts.get(key)?.state === 'open'
  })
  const inPlan = new Set(keys)

  const toTicket = (key: string, { repo, title, url, text, skip, blockedBy: blockers, linked, needsRelease: released, unplaced: words }: SourcePart): PlannedTicket => {
    const blockedBy = new Set<string>()
    const needsRelease = new Set(released.map(nameOf))
    const unplaced = words.map((some) => ({ words: some, why: 'That names no issue. Write its number, such as #12' }))
    for (const { key: other, state } of blockers) {
      const name = nameOf(other)
      const task = store.byKey(name)
      // Kiln's own task says more than a closed issue, unless someone else did the work.
      const isTakenOut = old.has(name) && !inPlan.has(name)
      const isDone = state === 'done' && (!task || isTakenOut || (isFinal(task.state) && task.state !== 'done'))
      if (name === nameOf(read.key)) unplaced.push({ words: labelOf(name), why: 'That is the issue of the whole plan, which is never built' })
      else if (inPlan.has(name) || (state === 'open' && !isDone)) blockedBy.add(name)
      // That it was closed since you approved the plan is no change of the plan.
      else if (old.get(key)?.blockedBy.includes(name) && !old.has(name)) blockedBy.add(name)
      else if (task && !isDone) blockedBy.add(name)
      // It is merged, and its release may still be missing.
      else if (needsRelease.has(name) && (!task || task.state === 'done')) blockedBy.add(name)
      else if (!isDone) unplaced.push({ words: labelOf(name), why: state === 'missing' ? "That can't be found" : 'That was closed without being done' })
    }
    const own = repoOf(repo)
    return {
      key, file: labelOf(key), title, text, url, ...(own === read.repo ? {} : { repo: own }), blockedBy: [...blockedBy],
      ...(needsRelease.size > 0 ? { needsRelease: [...needsRelease].filter((other) => blockedBy.has(other)) } : {}), unplaced,
      ...(linked.length > 0 ? { linked: linked.map((other) => labelOf(nameOf(other))) } : {}),
      ...(skip ? { refused: skip } : {}),
    }
  }
  const tickets = keys.map((key) => {
    const ticket = old.get(key)
    return ticket && hasBegun(ticket) ? ticket : toTicket(key, parts.get(key)!)
  })
  const leftOut = [...parts].filter(([key]) => !inPlan.has(key)).map(([key, { title }]) => `${labelOf(key)} ${title}`)
  return { repo: read.repo, title: read.title, tickets, leftOut, source: { name: source.name, ...(automation === undefined ? {} : { automation }), key: read.key, url: read.url } }
}
