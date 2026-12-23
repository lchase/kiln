import type { StatusUpdatesInfo, TaskStore } from '../store.js'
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
  /** By task, with when to try again. */
  readonly #failed = new Map<number, { problem: string; tryAt: number }>()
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
    const { store, source, report } = this.#opts
    return {
      supported: report.supported,
      unsent: store.unsentProgress(source.name).length,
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
    const { store, source, report } = this.#opts
    const { signal } = this.#closed
    const unsent = store.unsentProgress(source.name)
    for (const id of this.#failed.keys()) if (!unsent.some((task) => task.id === id)) this.#failed.delete(id)

    for (const { id, dedupeKey, progress } of unsent) {
      if ((this.#failed.get(id)?.tryAt ?? 0) > Date.now()) continue
      const key = dedupeKey.slice(source.name.length + 1)
      try {
        await report.send(key, progress, signal)
      } catch (err) {
        if (signal.aborted) return
        if (err instanceof SourceDownError) throw err
        this.#failed.set(id, { problem: `${key}: ${err instanceof Error ? err.message : String(err)}`, tryAt: Date.now() + TRY_AGAIN_MS })
        continue
      }
      // The store may be closed by now. Sending the same status again does no harm.
      if (signal.aborted) return
      store.progressSent(id, progress)
      this.#failed.delete(id)
    }
  }
}
