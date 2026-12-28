import type { TaskRunner } from '../run/runner.js'
import type { SkippedItem, SourceStatus, TaskStore } from '../store.js'
import { planOf } from '../run/plans.js'
import { takeInPlans } from './plan-intake.js'
import { StatusUpdates } from './status-updates.js'
import { findLoop, loopLabel, lookAtBlockers } from '../run/blockers.js'
import { SourceDownError, type Blocker, type ReadyItem, type Source } from './source.js'

const DAY_MS = 24 * 60 * 60 * 1000
/** Looking at a skipped item takes a few questions, and sources limit how many Kiln may ask. */
const LOOK_AGAIN_MS = 5 * 60_000
/** Following a longer trail than this isn't worth the requests. */
const MOST_BLOCKERS = 50

export interface SourceSetup {
  source: Source
  /** The most tasks it may add in any 24 hours. */
  newTasksPerDay: number
}

export interface IntakeOptions {
  store: TaskStore
  runner: Pick<TaskRunner, 'factory' | 'factoryFor' | 'wake' | 'waitingForTicket' | 'changeTicket' | 'waitingForOthers' | 'changeBlockers'>
  sources: SourceSetup[]
  checkEveryMs?: number
}

interface Watched extends SourceSetup {
  status: SourceStatus
  /** By key, with when Kiln looked at it. */
  skipped: Map<string, SkippedItem & { at: number }>
  /** Tickets that weren't ready, by key, with when they had last changed as Kiln read them. */
  read: Map<string, string>
  timer?: NodeJS.Timeout
  updates?: StatusUpdates
}

/** Turns what is ready in each source into tasks, and tells the source how they are going. Each source is checked on its own, so one that fails or hangs
 * holds up no other. */
export class Intake {
  readonly #opts: IntakeOptions
  readonly #watched: Watched[]
  readonly #closed = new AbortController()

  constructor(opts: IntakeOptions) {
    this.#opts = opts
    this.#watched = opts.sources.map((setup) => {
      const { name, title, ready } = setup.source
      const status = { name, title, ready, newTasksPerDay: setup.newTasksPerDay, addedToday: 0, problems: [], held: 0, skipped: [] }
      const { report } = setup.source
      const updates = report && new StatusUpdates({ store: opts.store, source: setup.source, report, checkEveryMs: opts.checkEveryMs })
      return { ...setup, status, skipped: new Map(), read: new Map(), updates }
    })
  }

  /** Checks every source now, then again about once a minute. */
  start(): void {
    for (const watched of this.#watched) {
      watched.updates?.start()
      void this.#keepChecking(watched)
    }
  }

  close(): void {
    this.#closed.abort()
    for (const { timer, updates } of this.#watched) {
      clearTimeout(timer)
      updates?.close()
    }
  }

  status(): SourceStatus[] {
    return this.#watched.map(({ source, status, updates }) => ({ ...status, ...this.#today(source, status.newTasksPerDay), updates: updates?.status() }))
  }

  /** Checks every source once. */
  async check(): Promise<void> {
    await Promise.all(this.#watched.map((watched) => this.#check(watched)))
  }

  async #keepChecking(watched: Watched): Promise<void> {
    await this.#check(watched)
    if (this.#closed.signal.aborted) return
    const wait = Math.max(this.#opts.checkEveryMs ?? 60_000, Date.parse(watched.status.retryAt ?? '') - Date.now() || 0)
    // A longer wait would overflow the timer and run at once.
    watched.timer = setTimeout(() => void this.#keepChecking(watched), Math.min(wait, DAY_MS))
  }

  /** Never throws. What went wrong is in the status, and the next check tries again. */
  async #check(watched: Watched): Promise<void> {
    const { status } = watched
    try {
      const found = await this.#takeIn(watched)
      if (this.#closed.signal.aborted) return
      Object.assign(status, { ...found, down: undefined, retryAt: undefined })
    } catch (err) {
      if (this.#closed.signal.aborted) return
      status.down = messageOf(err)
      status.retryAt = err instanceof SourceDownError ? err.retryAt?.toISOString() : undefined
    }
    status.checkedAt = new Date().toISOString()
  }

  async #takeIn(watched: Watched): Promise<Pick<SourceStatus, 'problems' | 'held' | 'skipped'>> {
    const { source, newTasksPerDay, skipped } = watched
    const { store, runner } = this.#opts
    const { signal } = this.#closed
    const { repositories } = runner.factory()
    const { items, problems: listProblems } = await source.list(repositories, signal)
    const plans = await takeInPlans(source, items, { store, runner, repositories, signal })
    const problems = [...listProblems, ...plans.problems, ...(await this.#lookForChanges(watched, items)), ...(await this.#lookAtWaiting(source))]
    const planned = new Set(store.plans().flatMap(({ tickets, next }) => [...tickets, ...(next?.tickets ?? [])]).map(({ key }) => key.toLowerCase()))
    const fresh = signal.aborted ? [] : items.filter(({ key, isPlan }) => !store.byKey(keyOf(source, key)) && !planned.has(keyOf(source, key).toLowerCase()) && !(isPlan && source.readPlan))
    for (const key of skipped.keys()) if (!fresh.some((item) => item.key === key)) skipped.delete(key)

    let held = 0
    for (const listed of fresh) {
      const { key } = listed
      if (Date.now() - (skipped.get(key)?.at ?? 0) < LOOK_AGAIN_MS) continue
      if (this.#today(source, newTasksPerDay).nextAt !== undefined) {
        // Not looked at now, so it still counts as skipped if it was.
        if (!skipped.has(key)) held += 1
        continue
      }
      try {
        const reason = await this.#add(source, listed, repositories)
        if (signal.aborted) break
        if (reason) skipped.set(key, { key, title: listed.title, url: listed.url, reason, at: Date.now() })
        else skipped.delete(key)
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${key}: ${messageOf(err)}`)
      }
    }
    return { problems, held, skipped: [...plans.skipped, ...[...skipped.values()].map(({ at: _, ...item }) => item)] }
  }

  /** Has tickets checked again that weren't ready and were changed since. Gives what went wrong. */
  async #lookForChanges({ source, read }: Watched, items: ReadyItem[]): Promise<string[]> {
    const { runner, store } = this.#opts
    const { signal } = this.#closed
    const problems: string[] = []
    const plans = store.plans()
    // You are asked about any change in a plan.
    const waiting = new Map(runner.waitingForTicket(source.name).filter((task) => !planOf(task, plans)).map((task) => [task.dedupeKey.toLowerCase(), task]))
    for (const { key, changedAt } of items) {
      const task = waiting.get(keyOf(source, key).toLowerCase())
      if (!task || (changedAt !== undefined && read.get(key) === changedAt)) continue
      try {
        const item = await source.read(key, signal)
        if (signal.aborted) break
        if (item && !item.skip) runner.changeTicket(task.id, item)
        // Times can be in whole seconds, so another change right after this one would look the same.
        if (changedAt !== undefined && Date.now() - Date.parse(changedAt) > 5000) read.set(key, changedAt)
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${key}: ${messageOf(err)}`)
      }
    }
    for (const key of read.keys()) if (!waiting.has(keyOf(source, key).toLowerCase())) read.delete(key)
    return problems
  }

  /** Adds the item as a task, or gives the reason why not. */
  async #add(source: Source, { key }: ReadyItem, repositories: string[]): Promise<string | undefined> {
    const { store, runner } = this.#opts
    const item = await source.read(key, this.#closed.signal)
    if (!item || this.#closed.signal.aborted) return undefined
    if (item.skip) return item.skip
    // It got parts just now, so the next check reads it as a plan.
    if (item.isPlan && source.readPlan) return undefined
    const parent = await source.parentOf?.(key, this.#closed.signal)
    if (this.#closed.signal.aborted) return undefined
    if (parent && !store.byKey(keyOf(source, parent))) return `It is part of ${parent}, which is handed over as a whole`
    const { repo, title, text, url } = item
    if (!repositories.includes(repo)) return `The factory doesn't list its repository, ${repo}`

    const blockers = item.blockedBy.map((blocker) => ({ ...blocker, key: keyOf(source, blocker.key) }))
    const missing = blockers.find((blocker) => blocker.state === 'missing' && !store.byKey(blocker.key))
    // Most likely a mistake in the text.
    if (missing) return `Blocked by ${missing.key.slice(source.name.length + 1)}, which can't be found`
    const loop = await this.#loopFrom(source, key, item.blockedBy)
    if (this.#closed.signal.aborted) return undefined
    if (loop) return loop

    const workflow = runner.factoryFor(repo).name
    const { blockedBy = [], ...change } = lookAtBlockers(blockers, (other) => store.byKey(other))
    const { task, created } = store.add({ source: source.name, dedupeKey: keyOf(source, key), repo, title, text, url, workflow, blockedBy })
    if (created && blockedBy.length > 0) store.record(task.id, change)
    runner.wake()
    return undefined
  }

  /** Looks again at what tasks from this source wait for. Gives what went wrong. */
  async #lookAtWaiting(source: Source): Promise<string[]> {
    const { runner, store } = this.#opts
    const { signal } = this.#closed
    const problems: string[] = []
    const plans = store.plans()
    for (const task of runner.waitingForOthers(source.name)) {
      if (signal.aborted) break
      const { id, dedupeKey, title, text, blockedBy } = task
      const key = dedupeKey.slice(source.name.length + 1)
      try {
        const plan = planOf(task, plans)
        if (plan?.source?.name === source.name && !plan.ended) {
          // The plan says what it waits for. Here it only matters whether work that Kiln has no task for is done.
          if (blockedBy.every((other) => store.byKey(other))) continue
          const states = new Map((await source.blockersOf(key, signal)).map((blocker) => [keyOf(source, blocker.key).toLowerCase(), blocker.state]))
          if (signal.aborted) break
          runner.changeBlockers(id, { title, text, blockers: blockedBy.map((other) => ({ key: other, state: states.get(other.toLowerCase()) ?? 'open' })) })
          continue
        }
        const item = await source.read(key, signal)
        const loop = item && !item.skip && (await this.#loopFrom(source, key, item.blockedBy))
        if (signal.aborted) break
        const trouble = item ? item.skip || loop || undefined : `Its ticket is gone, closed, or no longer marked as ready`
        runner.changeBlockers(id, trouble !== undefined || !item ? { trouble } : { title: item.title, text: item.text, blockers: item.blockedBy.map((blocker) => ({ ...blocker, key: keyOf(source, blocker.key) })) })
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${key}: ${messageOf(err)}`)
      }
    }
    return problems
  }

  /** Follows what blocks what, and names a round trip. Undefined when there is none. */
  async #loopFrom(source: Source, start: string, blockers: Blocker[]): Promise<string | undefined> {
    // Repository names can be written in more than one way.
    const same = (key: string) => keyOf(source, key).toLowerCase()
    const names = new Map([[same(start), keyOf(source, start)]])
    const next = new Map<string, string[]>()
    const open = [{ key: start, blockers }]
    for (let at = open.shift(); at; at = open.shift()) {
      const waits = at.blockers.filter(({ state }) => state === 'open')
      next.set(same(at.key), waits.map(({ key }) => same(key)))
      for (const { key } of waits) {
        // One that has started waits for nothing any more.
        if (names.has(same(key)) || names.size >= MOST_BLOCKERS || this.#opts.store.byKey(keyOf(source, key))?.factoryVersion) continue
        names.set(same(key), keyOf(source, key))
        open.push({ key, blockers: await source.blockersOf(key, this.#closed.signal) })
      }
    }
    const loop = findLoop(same(start), next)
    return loop && loopLabel(loop.map((key) => names.get(key) ?? key))
  }

  /** How much of the limit is used. A task no longer counts 24 hours after it was added. */
  #today({ name }: Source, limit: number): Pick<SourceStatus, 'addedToday' | 'nextAt'> {
    const added = this.#opts.store.whenAdded(name, new Date(Date.now() - DAY_MS))
    // With a limit that was lowered since, more than one has to fall out first.
    const last = added.at(-limit)
    return { addedToday: added.length, nextAt: last && new Date(Date.parse(last) + DAY_MS).toISOString() }
  }
}

const keyOf = (source: Source, key: string) => `${source.name}:${key}`
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))
