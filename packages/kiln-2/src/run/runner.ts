import path from 'node:path'
import { createRunId, type AdapterId } from '@lchase/yak'
import { FactoryLibrary } from '../factory/library.js'
import { formatProblem } from '../factory/problem.js'
import type { Factory } from '../factory/types.js'
import { isFinal, type Task, type TaskStore } from '../store.js'
import { nextStep } from './next.js'
import { stagePrompt } from './prompt.js'
import { Repositories } from './repos.js'
import { runVisit } from './visit.js'

export interface RunnerOptions {
  store: TaskStore
  /** Kiln's home folder. */
  home: string
  /** The factory folder. */
  factoryDir: string
  /** Where to fetch each repository from. See `Repositories`. */
  repos?: Record<string, string>
  tasksAtOnce?: number
  adapter?: AdapterId
  /** Starts yak. Only tests set it. */
  command?: [string, ...string[]]
}

/**
 * Takes queued tasks through their workflow. Every step is saved before it
 * starts and once it ends, so any of this can stop at any point.
 */
export class TaskRunner {
  readonly #opts: RunnerOptions
  readonly #store: TaskStore
  readonly #library: FactoryLibrary
  readonly #repositories: Repositories
  readonly #limit: number
  readonly #active = new Map<number, { cancel: AbortController; ended: Promise<void> }>()
  #closed = false

  constructor(opts: RunnerOptions) {
    this.#opts = opts
    this.#store = opts.store
    this.#library = new FactoryLibrary(opts.home)
    this.#repositories = new Repositories(path.join(opts.home, 'repos'), opts.repos)
    this.#limit = opts.tasksAtOnce ?? 3
  }

  /** The newest valid factory. Throws when it can't run a task for this repository. */
  factoryFor(repo: string): Factory {
    const { factory, problems } = this.#library.refresh(this.#opts.factoryDir)
    if (!factory) throw new Error(`the factory has mistakes:\n${problems.map(formatProblem).join('\n')}`)
    if (factory.notYet.length > 0) {
      throw new Error(`Kiln can't run this factory yet, because it uses:\n${factory.notYet.map(formatProblem).join('\n')}`)
    }
    const names = factory.repositories.map(({ owner, name }) => `${owner}/${name}`)
    if (!names.includes(repo)) throw new Error(`the factory doesn't list the repository "${repo}". It has: ${names.join(', ')}`)
    return factory
  }

  /** Starts what can start now. Call it after anything changes. */
  wake(): void {
    if (this.#closed) return
    // Tasks that were running when Kiln stopped come first, and already have their place.
    for (const task of this.#store.inState('running')) if (!this.#active.has(task.id)) this.#begin(task)
    for (const task of this.#store.inState('queued')) {
      if (this.#active.size >= this.#limit) return
      this.#begin(task)
    }
  }

  /** Stops the task and everything running for it. False when it had already ended. */
  async cancel(id: number): Promise<boolean> {
    const active = this.#active.get(id)
    if (active) {
      active.cancel.abort()
      await active.ended
      return this.#store.get(id)?.state === 'cancelled'
    }
    const task = this.#store.get(id)
    if (!task || isFinal(task.state)) return false
    this.#store.record(id, { state: 'cancelled' })
    return true
  }

  /** Starts nothing more. Runs in progress keep going, and the next start of Kiln picks them up. */
  close(): void {
    this.#closed = true
  }

  /** Resolves when nothing is running. */
  async idle(): Promise<void> {
    while (this.#active.size > 0) await Promise.all([...this.#active.values()].map(({ ended }) => ended))
  }

  #begin(task: Task): void {
    const cancel = new AbortController()
    const ended = this.#run(task, cancel.signal)
      .catch((err: unknown) => {
        if (this.#closed) return
        if (cancel.signal.aborted) this.#store.record(task.id, { state: 'cancelled' })
        else this.#store.record(task.id, { state: 'failed', reason: err instanceof Error ? err.message : String(err) })
      })
      // Only a broken database gets here. The task keeps its last saved state.
      .catch((err: unknown) => console.error(`task ${task.id}:`, err))
      .finally(() => {
        this.#active.delete(task.id)
        this.wake()
      })
    this.#active.set(task.id, { cancel, ended })
  }

  async #run(started: Task, signal: AbortSignal): Promise<void> {
    const { id } = started
    const taskDir = path.join(this.#opts.home, 'tasks', String(id))
    const worktree = path.join(taskDir, 'worktree')
    if (started.state === 'queued') this.#store.record(id, { state: 'running' })

    const task = started.factoryVersion ? started : await this.#prepare(started, worktree, signal)
    const factory = this.#library.get(task.factoryVersion ?? '')
    if (!factory?.workflow) throw new Error(`the saved copy of factory version ${task.factoryVersion} is gone or was changed`)

    for (;;) {
      if (this.#closed) return
      if (signal.aborted) {
        this.#store.record(id, { state: 'cancelled' })
        return
      }
      const history = this.#store.history(id)
      const next = nextStep(factory.workflow, history)
      if (next.type === 'done') {
        this.#store.record(id, { state: 'done' })
        return
      }
      if (next.type === 'waiting') {
        this.#store.record(id, { state: 'waiting', reason: next.gate.prompt })
        return
      }

      const { visit, stage } = next
      const runId = next.type === 'running' ? next.runId : createRunId()
      // Saved before the run exists, so a crash right here can't lose or repeat it.
      if (next.type === 'start') this.#store.record(id, { events: [{ type: 'visit.started', visit, runId }] })

      const worker = factory.workers.find(({ name }) => name === stage.worker)
      if (!worker) throw new Error(`there is no worker "${stage.worker}"`)
      const result = await runVisit({
        visit,
        stage,
        runId,
        prompt: stagePrompt(task, worker, stage, history),
        model: worker.model,
        worktree,
        taskDir,
        adapter: this.#opts.adapter ?? 'claude-code',
        command: this.#opts.command,
        signal,
      })
      if (this.#closed) return

      if (result.status === 'cancelled') this.#store.record(id, { state: 'cancelled' })
      else if (result.status === 'failed') {
        const { reason, usage } = result
        this.#store.record(id, { events: [{ type: 'visit.failed', visit, reason, usage }], state: 'failed', reason })
      } else {
        const { output, usage } = result
        this.#store.record(id, { events: [{ type: 'visit.finished', visit, output, usage }] })
      }
      if (result.status !== 'finished') return
    }
  }

  async #prepare(task: Task, worktree: string, signal: AbortSignal): Promise<Task> {
    if (task.blockedBy.length > 0) throw new Error("it waits for other tasks, which Kiln can't track yet")
    const factory = this.factoryFor(task.repo)
    const { branch, base } = await this.#repositories.createWorktree(task.repo, task.id, worktree, signal)
    return this.#store.record(task.id, { factoryVersion: factory.version, branch, baseCommit: base })
  }
}
