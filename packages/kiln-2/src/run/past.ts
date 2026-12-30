import { answersIn, MAX_SET_NAME, undoneOf, whyNotKept, type AddedPastTasks, type PastTask, type PastTaskSetNow } from '../past-tasks.js'
import { lastCommit, type HistoryEntry, type Task, type TaskStore } from '../store.js'
import { pullNumber } from './follow.js'
import { wholeDiff } from './judge.js'
import { releasesFor } from './plan-changes.js'
import { planOf } from './plans.js'
import type { Repositories } from './repos.js'

/** Kiln can't do this with a set. The message says why. */
export class SetRefusedError extends Error {
  override name = 'SetRefusedError'
}

export interface PastTasksOptions {
  store: TaskStore
  repositories: Repositories
  /** The repositories that the factory has now. */
  names: () => string[]
}

/** The sets of finished tasks that you keep, and the code that each of those needs. */
export class PastTasks {
  /** Whether something else than a set still needs the code of a task. */
  isNeeded: (task: number) => boolean = () => false

  constructor(private readonly opts: PastTasksOptions) {}

  async list(): Promise<PastTaskSetNow[]> {
    const { store, repositories, names } = this.opts
    const sets = store.sets()
    const all = new Map(sets.flatMap(({ tasks }) => tasks.map((task) => [task.id, task] as const)))
    const known = new Set(names())
    const problems = new Map(
      await Promise.all(
        [...all.values()].map(async ({ id, repo, start, change }) => {
          if (!known.has(repo)) return [id, `Your factory doesn't have ${repo} any more`] as const
          if (!(await repositories.has(repo, start))) return [id, `Kiln's copy of ${repo} doesn't have commit ${start.slice(0, 7)} any more, which it started from`] as const
          if (!(await repositories.has(repo, change.from)) || !(await repositories.has(repo, change.to))) return [id, `Kiln's copy of ${repo} doesn't have the change any more that you merged`] as const
          return [id, undefined] as const
        }),
      ),
    )
    return sets.map((set) => ({
      ...set,
      tasks: set.tasks.map((task) => {
        const problem = problems.get(task.id)
        const undone = undoneOf(store.history(task.id))
        return { ...task, ...(problem ? { problem } : {}), ...(undone ? { undone } : {}) }
      }),
    }))
  }

  /** Gives a rerun the code that it starts from. */
  copyCode(repo: string, commit: string, folder: string, signal: AbortSignal): Promise<void> {
    return this.opts.repositories.copyCode(repo, commit, folder, signal)
  }

  /** What was merged, as one text. */
  async diffOf({ repo, change: { from, to } }: Pick<PastTask, 'repo' | 'change'>): Promise<string> {
    const { repositories } = this.opts
    return wholeDiff(await repositories.filesBetween(repo, from, to), (file) => repositories.diffOf(repo, from, to, file))
  }

  /** Lets git clean up the code of these tasks, unless something still needs it. */
  release(tasks: Pick<Task, 'id' | 'repo'>[]): Promise<void> {
    return this.#letGo(tasks)
  }

  /** Makes an empty set, and gives its number. */
  create(name: string): number {
    return this.opts.store.addSet(this.#freeName(name))
  }

  rename(id: number, name: string): void {
    this.opts.store.renameSet(id, this.#freeName(name, id))
  }

  /** Adds what can be done again, and says why not for the rest. */
  async add(set: number, ids: number[]): Promise<AddedPastTasks['refused']> {
    const { store } = this.opts
    const refused: AddedPastTasks['refused'] = []
    for (const id of new Set(ids)) {
      const task = store.get(id)
      if (!task) {
        refused.push({ id, title: `Task ${id}`, why: 'There is no such task' })
        continue
      }
      if (store.setsWith(id).includes(set)) continue
      try {
        const past = await this.#keep(task)
        // The set can have been removed while Kiln got the code.
        if (!store.keepTask(set, past)) throw new SetRefusedError('The set was removed')
      } catch (err) {
        refused.push({ id, title: task.title, why: err instanceof Error ? err.message : String(err) })
        await this.#letGo([task])
      }
    }
    return refused
  }

  async takeOut(set: number, id: number): Promise<void> {
    const past = this.opts.store.sets().find((one) => one.id === set)?.tasks.filter((task) => task.id === id) ?? []
    this.opts.store.takeOut(set, id)
    await this.#letGo(past)
  }

  /** The tasks themselves stay. */
  async remove(set: number): Promise<void> {
    const past = this.opts.store.sets().find((one) => one.id === set)?.tasks ?? []
    this.opts.store.removeSet(set)
    await this.#letGo(past)
  }

  #freeName(name: string, own?: number): string {
    const wanted = name.trim()
    if (wanted === '' || wanted.length > MAX_SET_NAME) throw new SetRefusedError(`A set needs a name of at most ${MAX_SET_NAME} characters`)
    if (this.opts.store.sets().some((set) => set.id !== own && set.name.toLowerCase() === wanted.toLowerCase())) throw new SetRefusedError(`There is already a set called ${wanted}`)
    return wanted
  }

  async #keep(task: Task): Promise<PastTask> {
    const { store, repositories, names } = this.opts
    const history = store.history(task.id)
    const why = whyNotKept(task, history)
    if (why) throw new SetRefusedError(why)
    if (!names().includes(task.repo)) throw new SetRefusedError(`Your factory doesn't have ${task.repo} any more`)
    const { id, source, dedupeKey, repo, title, text, url, workflow, automation, reportedBy, others, firstTitle, baseCommit, pullRequest } = task
    const merged = history.findLast((entry) => entry.type === 'pull_request.merged')
    const code = await repositories.keepPast(repo, {
      task: id,
      pull: pullNumber(task),
      base: baseCommit!,
      first: firstCommit(history),
      last: lastCommit(history, task)!,
      merged: merged?.type === 'pull_request.merged' ? merged.commit : undefined,
    })
    const releases = releasesFor(planOf(task, store.plans()), dedupeKey, store)
    const readable = history.flatMap((entry) => (entry.type === 'repo.readable' ? [{ repo: entry.repo, commit: entry.commit }] : []))
    return {
      id, source, dedupeKey, repo, title, text, url, workflow, automation, reportedBy, others, firstTitle,
      pullRequest: pullRequest!,
      ...code,
      ...answersIn(history),
      ...(releases.length > 0 ? { releases } : {}),
      ...(readable.length > 0 ? { readable } : {}),
    }
  }

  /** Git may clean up the code of tasks that are in no set any more. */
  async #letGo(tasks: Pick<Task, 'id' | 'repo'>[]): Promise<void> {
    for (const { id, repo } of tasks) if (this.opts.store.setsWith(id).length === 0 && !this.isNeeded(id)) await this.opts.repositories.forgetPast(repo, id)
  }
}

/** The task's own first one. Later its base moves, when it takes in what is new on the main branch. */
function firstCommit(history: HistoryEntry[]): string | undefined {
  const first = history.find((entry) => entry.type === 'visit.finished' && entry.commit !== undefined)
  return first?.type === 'visit.finished' ? first.commit : undefined
}
