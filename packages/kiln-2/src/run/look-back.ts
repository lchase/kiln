import { lastCommit, undoneIn, type Task, type TaskStore } from '../store.js'
import { pullNumber } from './follow.js'
import type { Repositories } from './repos.js'

/** A revert is no hurry, and each look fetches the repository. */
const LOOK_EVERY_MS = 6 * 60 * 60 * 1000

export interface LookBackOptions {
  store: TaskStore
  repositories: Repositories
  /** The repositories that the factory has now. Kiln leaves all others alone. */
  names: () => string[]
}

/** Looks at merged changes again for a while, to find out whether they were undone. */
export class LookBack {
  readonly #closed = new AbortController()
  #timer: NodeJS.Timeout | undefined
  #looking: Promise<void> | undefined

  constructor(private readonly opts: LookBackOptions) {}

  start(): void {
    void this.look()
    this.#timer = setInterval(() => void this.look(), LOOK_EVERY_MS)
  }

  close(): void {
    this.#closed.abort()
    clearInterval(this.#timer)
  }

  /** Never throws. */
  look(now?: Date): Promise<void> {
    this.#looking ??= this.#lookAtAll(now)
      .catch((err: unknown) => console.error('looking back at merged work:', err))
      .finally(() => (this.#looking = undefined))
    return this.#looking
  }

  async #lookAtAll(now?: Date): Promise<void> {
    const { store, repositories, names } = this.opts
    const { signal } = this.#closed
    const byRepo = new Map<string, Task[]>()
    for (const task of store.inState('done')) if (!task.pull && task.pullRequest) byRepo.set(task.repo, [...(byRepo.get(task.repo) ?? []), task])
    if (byRepo.size === 0) return
    const known = new Set(names())
    for (const [repo, tasks] of byRepo) {
      if (!known.has(repo)) continue
      const open = tasks.flatMap((task) => {
        const history = store.history(task.id)
        const merged = history.findLast((entry) => entry.type === 'pull_request.merged')
        return merged?.type === 'pull_request.merged' && !undoneIn(history).isFinal ? [{ task, history, merged }] : []
      })
      if (open.length === 0) continue
      let main: string
      try {
        main = await repositories.recentMain(repo, signal)
      } catch (err) {
        if (signal.aborted) return
        // The next look may work, and the other repositories are fine.
        report(repo, err)
        continue
      }
      for (const { task, history, merged } of open) {
        try {
          const last = lastCommit(history, task)
          const { undone, isFinal } = await repositories.lookBack(
            repo,
            main,
            { repo, pull: pullNumber(task), commit: merged.commit, at: merged.at, range: task.baseCommit && last && last !== task.baseCommit ? [task.baseCommit, last] : undefined },
            now,
          )
          if (signal.aborted) return
          if (!isFinal && JSON.stringify(undoneIn(history).undone) === JSON.stringify(undone)) continue
          store.record(task.id, { events: [{ type: 'pull_request.looked_back', ...(undone ? { undone } : {}), ...(isFinal ? { isFinal } : {}) }] })
        } catch (err) {
          if (signal.aborted) return
          // Its commits can be gone. That says nothing about the others.
          report(`${repo}, task ${task.id}`, err)
        }
      }
    }
  }
}

const report = (where: string, err: unknown) => console.error(`looking back at merged work in ${where}:`, err instanceof Error ? err.message : err)
