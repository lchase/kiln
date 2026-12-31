import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { enterBy } from '../factory/automations.js'
import { FactoryLibrary } from '../factory/library.js'
import { formatProblem } from '../factory/problem.js'
import type { Factory } from '../factory/types.js'
import { replaceFactory } from '../factory/write.js'
import { GitHubApi } from '../github.js'
import type { RunOf } from '../comparisons.js'
import type { PastTask, Rerun, RerunSummary } from '../past-tasks.js'
import type { Redactor } from '../redact.js'
import { SourceDownError } from '../sources/source.js'
import { hasEnded, TaskStore, type Task } from '../store.js'
import { Comparisons } from './comparisons.js'
import { Imports } from './imports.js'
import { SetRefusedError } from './past.js'
import { SuggestionTests } from './suggestion-tests.js'
import { TaskRunner, type RunnerOptions } from './runner.js'
import { checkpointsFor, checkSandbox } from './sandbox.js'

export interface RerunsOptions extends Omit<RunnerOptions, 'reruns' | 'github'> {
  /** The one that runs your own tasks. They go first. */
  runner: TaskRunner
  redactor: Redactor
}

/** On which factory: a folder, or a version that a task ran on. Without either, on yours as it is now. */
export interface PickedFactory {
  folder?: string
  version?: string
  /** A version that belongs to a suggestion. */
  suggested?: string
}

/** Everything that is only needed while a rerun is at work. Its history, files and changes stay. */
const LEFTOVERS = ['worktree', 'copies', 'origins', 'reading', 'skills']

/**
 * Runs past tasks again. They have a home folder and a database of their own inside Kiln's, so that nothing which looks at your
 * tasks can see them: the Inbox, the numbers, the daily limits, and whatever tells GitHub or Jira about a task.
 */
export class Reruns {
  readonly store: TaskStore
  readonly runner: TaskRunner
  readonly comparisons: Comparisons
  /** Tries suggested changes to your factory on past tasks. */
  readonly tests: SuggestionTests
  readonly #opts: RerunsOptions
  readonly #home: string
  readonly #library: FactoryLibrary
  readonly #imports: Imports
  /** The same factory is read once. */
  #count = 0

  constructor(opts: RerunsOptions) {
    const { runner: own, redactor, store, ...rest } = opts
    this.#opts = opts
    this.#home = path.join(opts.home, 'reruns')
    mkdirSync(this.#home, { recursive: true, mode: 0o700 })
    this.store = new TaskStore(path.join(this.#home, 'kiln.db'), redactor)
    this.#imports = new Imports(path.join(this.#home, 'imports'), opts.repos)
    this.#library = new FactoryLibrary(this.#home, this.#imports.find)
    this.runner = new TaskRunner({
      ...rest,
      store: this.store,
      home: this.#home,
      github: NO_GITHUB,
      checkSetup: opts.checkSetup ?? (opts.adapter === 'mock' ? async () => [] : async () => checkSandbox(checkpointsFor(this.#repositories(), opts.sandbox))),
      reruns: {
        limits: store,
        hasRoom: () => this.hasRoom,
        copyCode: (repo, commit, folder, signal) => own.past.copyCode(repo, commit, folder, signal),
        onEnded: () => {
          this.#clear()
          // It starts your own tasks first, and then the next rerun.
          own.wake()
        },
      },
    })
    this.comparisons = new Comparisons({ store: this.store, ownStore: store, own, reruns: this, home: this.#home })
    this.tests = new SuggestionTests({ store, own, comparisons: this.comparisons })
    const { runner, comparisons } = this
    own.share({
      get atWork() {
        return runner.atWork + comparisons.atWork
      },
      wake: () => {
        runner.wake()
        comparisons.wake()
      },
    })
    own.past.isNeeded = (task) => comparisons.needs(task)
  }

  /** Picks up what was going on when Kiln stopped. */
  start(): void {
    this.#clear()
    this.runner.start()
  }

  /** One place stays free for a task of your own, unless there is only one. */
  get hasRoom(): boolean {
    const { runner } = this.#opts
    return runner.freePlaces > (runner.tasksAtOnce > 1 ? 1 : 0)
  }

  close(): void {
    this.comparisons.close()
    this.runner.close()
  }

  /** Newest first. */
  list(): RerunSummary[] {
    return this.store.list().toReversed().map((task) => {
      const record = this.store.recordOf(task.id)
      const history = this.store.history(task.id)
      return {
        ...this.store.summary(task),
        questions: history.filter(({ type }) => type === 'question.asked').length,
        ...(record ? { record } : {}),
      }
    })
  }

  /** Has a task of a set done again. Throws `SetRefusedError` when that can't be. */
  async add(set: number, id: number, picked: PickedFactory = {}): Promise<Task> {
    const { runner } = this.#opts
    const past = (await runner.past.list()).find((one) => one.id === set)?.tasks.find((task) => task.id === id)
    if (!past) throw new SetRefusedError(`The set has no task ${id}`)
    if (past.problem) throw new SetRefusedError(`It can't be run now. ${past.problem}`)
    const { factory, folder } = await this.pick(picked)
    this.check(factory, past)
    const task = this.queue(past, { version: factory.version, folder })
    runner.wake()
    return task
  }

  /** Reads a factory, and saves a copy of it. */
  async pick(picked: PickedFactory): Promise<{ factory: Factory; folder: string }> {
    const folder = this.#folderOf(picked)
    return { factory: await this.#read(folder, picked.version !== undefined || picked.suggested !== undefined), folder }
  }

  /** Puts the files of a saved factory in your factory folder. `seen` is the version that you know is in there now. */
  async takeOver(version: string, seen: string): Promise<void> {
    const { factoryDir } = this.#opts
    if ((await this.pick({})).factory.version !== seen) throw new SetRefusedError('Your factory folder has changed since you looked. Look at the difference again')
    const [before, now] = [this.#library.read(seen), this.#library.read(version)]
    if (!before || !now) throw new SetRefusedError(`Kiln has no copy of version ${version} any more`)
    replaceFactory(factoryDir, before.files, now.files)
    const found = this.#library.refresh(factoryDir)
    if (found.problems.length === 0 && found.factory?.version === version) return
    replaceFactory(factoryDir, now.files, before.files)
    throw new SetRefusedError(`Something else in ${factoryDir} doesn't fit this factory, so Kiln put your files back.${found.problems.map((problem) => `\n${formatProblem(problem)}`).join('')}`)
  }

  /** A saved one. */
  factory(version: string): Factory | undefined {
    return this.#library.get(version)
  }

  /** Queues a run on a factory that `pick` read. */
  queue(past: PastTask, { version, folder }: Rerun['factory'], comparison?: RunOf): Task {
    const { id, dedupeKey: key } = past
    const { source, repo, title, text, url, automation, reportedBy, others, firstTitle, pullRequest, start, change, answers, accepted, releases, readable } = past
    this.#count++
    const { task } = this.store.add({
      source, repo, title, text, url, automation, reportedBy, others, firstTitle,
      workflow: this.factory(version)?.name ?? past.workflow,
      dedupeKey: `rerun:${id}:${Date.now()}:${this.#count}`,
      rerun: { of: id, key, factory: { version, folder }, pullRequest, start, change, answers, accepted, releases, readable, ...(comparison ? { comparison } : {}) },
    })
    return task
  }

  #folderOf({ folder, version, suggested }: PickedFactory): string {
    if (suggested !== undefined) {
      const found = this.#opts.runner.improving.folderOf(suggested)
      if (!found) throw new SetRefusedError('Kiln has no copy of this suggestion any more')
      return found
    }
    if (version !== undefined) {
      const found = this.#opts.runner.folderOf(version)
      if (!found) throw new SetRefusedError(`Kiln has no copy of version ${version} of your factory`)
      return found
    }
    if (folder === undefined) return this.#opts.factoryDir
    const full = folder.trim().replace(/^~(?=$|\/)/, homedir())
    if (!path.isAbsolute(full)) throw new SetRefusedError('Give the whole path of the factory folder, starting with / or ~')
    if (!existsSync(full)) throw new SetRefusedError(`There is no folder ${full}`)
    return full
  }

  /** Saves a copy of the factory, so that a change to its folder doesn't matter any more. */
  async #read(folder: string, isSaved: boolean): Promise<Factory> {
    let result = this.#library.refresh(folder, isSaved)
    // It may take skills from another repository.
    if (await this.#imports.settled()) result = this.#library.refresh(folder, isSaved)
    const { factory, problems } = result
    if (problems.length > 0 || !factory) throw new SetRefusedError(`The factory in ${folder} has mistakes:\n${problems.map(formatProblem).join('\n')}`)
    if (factory.notYet.length > 0) throw new SetRefusedError(`Kiln can't run this factory yet, because it uses:\n${factory.notYet.map(formatProblem).join('\n')}`)
    return factory
  }

  /** Throws `SetRefusedError` when the task can't run on this factory. */
  check(factory: Factory, { repo, automation }: PastTask): void {
    if (!factory.repositories.some(({ owner, name }) => `${owner}/${name}` === repo)) throw new SetRefusedError(`This factory doesn't have ${repo}`)
    try {
      enterBy(factory, automation)
    } catch (err) {
      throw new SetRefusedError(`This task can't begin in this factory: ${(err as Error).message}`)
    }
  }

  /** Those that the reruns which haven't ended work on. */
  #repositories(): Factory['repositories'] {
    return this.store.list().flatMap(({ state, repo, rerun }) => {
      if (hasEnded(state) || !rerun) return []
      return this.#library.get(rerun.factory.version)?.repositories.filter(({ owner, name }) => `${owner}/${name}` === repo) ?? []
    })
  }

  /** Each has a whole copy of the repository. Once it has ended, only the commits are needed. */
  #clear(): void {
    for (const { id, state } of this.store.list()) {
      const folder = path.join(this.#home, 'tasks', String(id))
      if (hasEnded(state) && existsSync(path.join(folder, 'origins'))) for (const name of LEFTOVERS) rmSync(path.join(folder, name), { recursive: true, force: true })
    }
  }
}

/** Nothing of a rerun may reach GitHub, and what is there now says nothing about then. */
const NO_GITHUB = new (class extends GitHubApi {
  override async token(): Promise<string> {
    throw new SourceDownError('A rerun has no access to GitHub')
  }
})()
