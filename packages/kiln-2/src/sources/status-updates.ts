import type { StatusUpdatesInfo, TaskStore } from '../store.js'
import { planProgress } from '../run/plans.js'
import type { Progress } from '../task.js'
import { SourceDownError, type Source, type StatusReport } from './source.js'

const CHECK_EVERY_MS = 60_000
/** After an error about one item, which is unlikely to be gone in a minute. */
const TRY_AGAIN_MS = 5 * 60_000

export interface StatusUpdatesOptions {
  store: TaskStore
  source: Source
  report: StatusReport
  checkEveryMs?: number
}

/**
 * Tells one source how its tasks are going. The store knows what was sent
 * last, so only the newest status is sent, and one that couldn't be sent goes
 * later, also after a restart. Tasks never wait for this.
 */
export class StatusUpdates {
  readonly #opts: StatusUpdatesOptions
  readonly #closed = new AbortController()
  /** By key, with when to try again. */
  readonly #failed = new Map<string, { problem: string; tryAt: number }>()
  #down: { message: string; retryAt?: Date } | undefined
  #sending: Promise<void> | undefined
  #changed = false
  #timer: NodeJS.Timeout | undefined
  #stopListening: (() => void) | undefined

  constructor(opts: StatusUpdatesOptions) {
    this.#opts = opts
  }

  start(): void {
    this.#stopListening = this.#opts.store.onChange(() => {
      this.#follow()
      // The timer finds out when the source is back.
      if (!this.#down) void this.send()
    })
    this.#timer = setInterval(() => {
      if ((this.#down?.retryAt?.getTime() ?? 0) <= Date.now()) void this.send()
    }, this.#opts.checkEveryMs ?? CHECK_EVERY_MS)
    void this.send()
  }

  close(): void {
    this.#closed.abort()
    this.#stopListening?.()
    clearInterval(this.#timer)
  }

  status(): StatusUpdatesInfo {
    const { report } = this.#opts
    return {
      supported: report.supported,
      unsent: this.#unsent().length,
      down: this.#down?.message,
      problems: [...this.#failed.values()].map(({ problem }) => problem),
    }
  }

  /** Sends what hasn't been sent. Never throws. */
  send(): Promise<void> {
    this.#changed = true
    this.#sending ??= this.#sendAll().finally(() => {
      this.#sending = undefined
      // It changed right as the last round ended.
      if (this.#changed && !this.#down && !this.#closed.signal.aborted) void this.send()
    })
    return this.#sending
  }

  /** What the source doesn't know yet about its tasks, and about its plans as a whole. */
  #unsent(): { key: string; progress?: Progress; sent: () => void }[] {
    const { store, source } = this.#opts
    const tasks = store.unsentProgress(source.name).flatMap(({ id, keys, progress }) => {
      // Until all of its issues show it, each is told again. That does no harm.
      const left = new Set(keys)
      return keys.map((key) => ({ key: key.slice(source.name.length + 1), progress, sent: () => void (left.delete(key) && left.size === 0 && store.progressSent(id, progress)) }))
    })
    const plans = store.plans().flatMap((plan) => {
      if (plan.source?.name !== source.name) return []
      const progress = planProgress(plan, store)
      return progress === plan.shown ? [] : [{ key: plan.source.key, progress, sent: () => store.notePlan(plan.id, { shown: progress }) }]
    })
    return [...tasks, ...plans]
  }

  #follow(): void {
    this.#opts.store.followProgress(this.#opts.source.name)
  }

  async #sendAll(): Promise<void> {
    try {
      // A task can change while its last status is on its way.
      while (this.#changed && !this.#closed.signal.aborted) {
        this.#changed = false
        this.#follow()
        await this.#sendOnce()
        this.#down = undefined
      }
    } catch (err) {
      const retryAt = err instanceof SourceDownError ? err.retryAt : undefined
      this.#down = { message: err instanceof Error ? err.message : String(err), retryAt }
    }
  }

  async #sendOnce(): Promise<void> {
    const { report } = this.#opts
    const { signal } = this.#closed
    const unsent = this.#unsent()
    for (const key of this.#failed.keys()) if (!unsent.some((one) => one.key === key)) this.#failed.delete(key)

    for (const { key, progress, sent } of unsent) {
      if ((this.#failed.get(key)?.tryAt ?? 0) > Date.now()) continue
      try {
        await report.send(key, progress, signal)
      } catch (err) {
        if (signal.aborted) return
        if (err instanceof SourceDownError) throw err
        this.#failed.set(key, { problem: `${key}: ${err instanceof Error ? err.message : String(err)}`, tryAt: Date.now() + TRY_AGAIN_MS })
        continue
      }
      // The store may be closed by now. Sending the same status again does no harm.
      if (signal.aborted) return
      sent()
      this.#failed.delete(key)
    }
  }
}
