import type { TaskRunner } from '../run/runner.js'
import type { SkippedItem, SourceStatus, TaskStore } from '../store.js'
import { StatusUpdates } from './status-updates.js'
import { SourceDownError, type ReadyItem, type Source } from './source.js'

const DAY_MS = 24 * 60 * 60 * 1000
/** Looking at a skipped item takes a few questions, and sources limit how many Kiln may ask. */
const LOOK_AGAIN_MS = 5 * 60_000

export interface SourceSetup {
  source: Source
  /** The most tasks it may add in any 24 hours. */
  newTasksPerDay: number
}

export interface IntakeOptions {
  store: TaskStore
  runner: Pick<TaskRunner, 'factory' | 'factoryFor' | 'wake' | 'waitingForTicket' | 'changeTicket'>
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
    const problems = [...listProblems, ...(await this.#lookForChanges(watched, items))]
    const fresh = signal.aborted ? [] : items.filter(({ key }) => !store.has(keyOf(source, key)))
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
    return { problems, held, skipped: [...skipped.values()].map(({ at: _, ...item }) => item) }
  }

  /** Has tickets checked again that weren't ready and were changed since. Gives what went wrong. */
  async #lookForChanges({ source, read }: Watched, items: ReadyItem[]): Promise<string[]> {
    const { runner } = this.#opts
    const { signal } = this.#closed
    const problems: string[] = []
    const waiting = new Map(runner.waitingForTicket(source.name).map((task) => [task.dedupeKey.toLowerCase(), task]))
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
    // Until Kiln can wait for blockers, it leaves the item where it is.
    const blocker = item.blockedBy.find(({ state }) => state !== 'done')
    if (blocker) return blocker.state === 'open' ? `Blocked by ${blocker.key}, which is still open` : `Blocked by ${blocker.key}, which can't be found`
    const { repo, title, text, url } = item
    if (!repositories.includes(repo)) return `The factory doesn't list its repository, ${repo}`

    store.add({ source: source.name, dedupeKey: keyOf(source, key), repo, title, text, url, workflow: runner.factoryFor(repo).name })
    runner.wake()
    return undefined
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
