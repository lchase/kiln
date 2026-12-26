import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createRunId, type AdapterId } from '@lchase/yak'
import { FactoryLibrary } from '../factory/library.js'
import { formatProblem } from '../factory/problem.js'
import type { Factory, Group } from '../factory/types.js'
import { GitHubApi } from '../github.js'
import { toolVersions } from '../versions.js'
import { ANSWERED, isFinal, type Answer, needsHelp, type FactorySummary, type Help, type HistoryEntry, type StageFile, type StageSummary, type SetupProblem, type Task, type TaskChange, type TaskEvent, type TaskStore } from '../store.js'
import { describePullRequest } from './description.js'
import { falseClaims } from './facts.js'
import { collectFiles, handedOver, HANDOVER, typeOf } from './files.js'
import { nextStep, stagesInOrder, type NextStep } from './next.js'
import { questionsIn, stagePrompt } from './prompt.js'
import { lastCommit, openPullRequest, whyNoPullRequest } from './pull-request.js'
import { Repositories } from './repos.js'
import { checkSandbox, type SandboxConfig } from './sandbox.js'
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
  sandbox?: SandboxConfig
  /** Kiln's access to GitHub, for its pull requests. */
  github?: GitHubApi
  /** Says what keeps agents from running. Default: `checkSandbox`, except for the mock agent. */
  checkSetup?: () => Promise<SetupProblem[]>
  /** How often the backup check runs. */
  checkEveryMs?: number
  /** Starts yak. Only tests set it. */
  command?: [string, ...string[]]
}

export interface ApprovalAnswer {
  /** The approval's name, such as `plan#1/plan_ok`. */
  approval: string
  answer: Answer
  /** Who gave it. */
  by: string
  note?: string
}

export interface Reply {
  /** The visit that asked, such as `build#1`. */
  question: string
  answer: string
  by: string
}

export interface AcceptedTicket {
  /** The visit that found something missing, such as `check_ticket#1`. */
  visit: string
  by: string
  note?: string
}

export interface Retry {
  /** The task's position when you decided. */
  position: number
  by: string
  note?: string
  /** Raises the limit it is stuck at by this many, instead of doing the last visit again. */
  rounds?: number
}

/** The task can't be helped like this, or no longer. */
export class RetryRefusedError extends Error {
  override name = 'RetryRefusedError'
}

/** The approval, question or ticket can't be answered, or no longer. */
export class ApprovalClosedError extends Error {
  override name = 'ApprovalClosedError'
}

/** How often a stage may correct an answer that isn't true. A wrong shape gets as many tries from yak. */
const MAX_CORRECTIONS = 2

/**
 * Takes queued tasks through their workflow. Every step is saved before it
 * starts and once it ends, so any of this can stop at any point.
 */
export class TaskRunner {
  readonly #opts: RunnerOptions
  readonly #store: TaskStore
  readonly #library: FactoryLibrary
  readonly #repositories: Repositories
  readonly #github: GitHubApi
  readonly #limit: number
  readonly #active = new Map<number, { cancel: AbortController; ended: Promise<void> }>()
  readonly #checkSetup: () => Promise<SetupProblem[]>
  /** What the last check found. Undefined when it is to be checked again. */
  #setup: SetupProblem[] | undefined
  /** Shown while a new check runs. */
  #lastProblems: SetupProblem[] = []
  #checking = false
  #closed = false
  #timer: NodeJS.Timeout | undefined

  constructor(opts: RunnerOptions) {
    this.#opts = opts
    this.#store = opts.store
    this.#library = new FactoryLibrary(opts.home)
    this.#repositories = new Repositories(path.join(opts.home, 'repos'), opts.repos)
    this.#github = opts.github ?? new GitHubApi()
    this.#limit = opts.tasksAtOnce ?? 3
    this.#checkSetup = opts.checkSetup ?? (() => checkSandbox(opts.sandbox))
    // The mock agent runs nothing, so it can go anywhere.
    if (!opts.checkSetup && opts.adapter === 'mock') this.#setup = []
  }

  /** The newest valid factory. Throws when Kiln can't run it. */
  #newest(): { factory: Factory; problems: string[] } {
    const { factory, problems } = this.#library.refresh(this.#opts.factoryDir)
    if (!factory) throw new Error(`the factory has mistakes:\n${problems.map(formatProblem).join('\n')}`)
    if (factory.notYet.length > 0) {
      throw new Error(`Kiln can't run this factory yet, because it uses:\n${factory.notYet.map(formatProblem).join('\n')}`)
    }
    return { factory, problems: problems.map(formatProblem) }
  }

  /** What new tasks run on. Throws when Kiln can't run it. */
  factory(): FactorySummary {
    const { factory, problems } = this.#newest()
    return { name: factory.name, repositories: repositoryNames(factory), stages: summarizeStages(factory), problems }
  }

  /** The stages of the version that a task runs on. */
  stagesOf(task: Task): StageSummary[] {
    const factory = task.factoryVersion ? this.#library.get(task.factoryVersion) : undefined
    return factory ? summarizeStages(factory) : []
  }

  /** A file that a visit handed over, and how a browser may show it. */
  readFile(task: Task, visit: string, name: string): { type: string; content: Buffer } | undefined {
    const history = this.#store.history(task.id)
    const finished = history.find((e) => e.type === 'visit.finished' && e.visit === visit)
    const started = history.find((e) => e.type === 'visit.started' && e.visit === visit)
    // Only a name from the list, so a request can't lead anywhere else.
    if (started?.type !== 'visit.started' || finished?.type !== 'visit.finished' || !finished.files?.some((file) => file.name === name)) return undefined
    const file = path.join(filesDir(path.join(this.#opts.home, 'tasks', String(task.id)), started.runId), name)
    if (!existsSync(file)) return undefined
    const content = readFileSync(file)
    return { type: typeOf(name, content), content }
  }

  /** The newest valid factory. Throws when it can't run a task for this repository. */
  factoryFor(repo: string): Factory {
    const { factory } = this.#newest()
    const names = repositoryNames(factory)
    if (!names.includes(repo)) throw new Error(`the factory doesn't list the repository "${repo}". It has: ${names.join(', ')}`)
    return factory
  }

  /** Picks up everything that Kiln left when it stopped, then checks again now and then in case a change was missed. */
  start(): void {
    this.wake()
    this.#timer = setInterval(() => {
      // Fixed in the meantime, perhaps.
      if (this.#setup?.length) this.#setup = undefined
      try {
        this.wake()
      } catch (err) {
        // The next check may work, for example once the disk has space again.
        console.error('backup check:', err)
      }
    }, this.#opts.checkEveryMs ?? 60_000)
  }

  /**
   * Compares the unfinished tasks with what is running, and starts what
   * should run and doesn't. Call it after anything changes. It changes
   * nothing when all is well, and never looks at tasks that have ended.
   */
  wake(): void {
    if (this.#closed) return
    // Tasks that were running when Kiln stopped come first, and already have their place.
    for (const task of this.#store.inState('running')) if (!this.#active.has(task.id)) this.#begin(task)
    // Nothing new starts where agents can't be kept in their sandbox.
    if (!this.#setup) return this.#lookAtSetup()
    if (this.#setup.length > 0) return
    // Then tasks that already did some work, such as one whose approval was just answered.
    const queued = this.#store.inState('queued')
    for (const task of [...queued.filter((t) => t.factoryVersion), ...queued.filter((t) => !t.factoryVersion)]) {
      if (this.#active.size >= this.#limit) return
      if (!this.#active.has(task.id)) this.#begin(task)
    }
  }

  /** What keeps tasks from starting on this computer, as of the last check. */
  get setupProblems(): SetupProblem[] {
    return this.#setup ?? this.#lastProblems
  }

  #lookAtSetup(): void {
    if (this.#checking) return
    this.#checking = true
    this.#checkSetup()
      .catch((err: unknown) => [{ problem: `The sandbox couldn't be checked: ${err instanceof Error ? err.message : String(err)}` }])
      .then((problems) => {
        this.#checking = false
        this.#setup = this.#lastProblems = problems
        this.wake()
      })
      .catch((err: unknown) => console.error('checking the sandbox:', err))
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

  /**
   * Saves the answer to an open approval, then goes on with the task or ends
   * it. Only the first answer counts: later ones throw `ApprovalClosedError`.
   */
  answer(id: number, { approval, answer, by, note }: ApprovalAnswer): void {
    // Nothing here waits, so no other answer can come in between.
    const history = this.#store.history(id)
    const earlier = history.find((e) => e.type === 'approval.answered' && e.visit === approval)
    if (earlier?.type === 'approval.answered') {
      throw new ApprovalClosedError(`${earlier.by} already ${ANSWERED[earlier.answer]} this`)
    }
    const task = this.#store.get(id)
    if (task?.state !== 'waiting') throw new ApprovalClosedError(`task ${id} is ${task?.state ?? 'gone'}, so it has no open approval`)
    if (!isOpened(history, approval)) throw new ApprovalClosedError(`task ${id} has no approval "${approval}"`)

    this.#store.record(id, {
      events: [{ type: 'approval.answered', visit: approval, answer, by, note }],
      ...(answer === 'reject' ? { state: 'rejected', reason: note } : { state: 'queued' }),
    })
    this.wake()
  }

  /** Saves your answer to an agent's question, then has the same stage go on. Only the first answer counts. */
  reply(id: number, { question, answer, by }: Reply): void {
    // Nothing here waits, so no other answer can come in between.
    const history = this.#store.history(id)
    const earlier = history.find((e) => e.type === 'question.answered' && e.visit === question)
    if (earlier?.type === 'question.answered') throw new ApprovalClosedError(`${earlier.by} already answered this: ${earlier.answer}`)
    const task = this.#store.get(id)
    const isAsked = history.some((e) => e.type === 'question.asked' && e.visit === question)
    if (task?.state !== 'waiting' || !isAsked) throw new ApprovalClosedError(`task ${id} has no open question from "${question}"`)

    this.#store.record(id, { events: [{ type: 'question.answered', visit: question, answer, by }], state: 'queued' })
    this.wake()
  }

  /** Sends a ticket on although something is missing. */
  acceptTicket(id: number, { visit, by, note }: AcceptedTicket): void {
    // Nothing here waits, so the ticket can't be changed in between.
    const task = this.#store.get(id)
    const next = task?.state === 'waiting' ? this.#nextFor(task) : undefined
    if (next?.type !== 'unready' || next.visit !== visit) throw new ApprovalClosedError(`task ${id} doesn't wait for its ticket any more. Look at it again`)
    this.#store.record(id, { events: [{ type: 'ticket.accepted', visit, by, note }], state: 'queued' })
    this.wake()
  }

  /** The tasks from this source that wait until their ticket has what is missing. */
  waitingForTicket(source: string): Task[] {
    return this.#store.inState('waiting').filter((task) => task.source === source && this.#nextFor(task)?.type === 'unready')
  }

  /** Takes over what the ticket says now, and has it checked again. False when nothing changed, or the task went on meanwhile. */
  changeTicket(id: number, now: { title: string; text: string }): boolean {
    const task = this.#store.get(id)
    const next = task?.state === 'waiting' ? this.#nextFor(task) : undefined
    const [title, text] = [this.#store.clean(now.title), this.#store.clean(now.text)]
    if (!task || next?.type !== 'unready' || (task.title === title && task.text === text)) return false
    this.#store.record(id, { title, text, events: [{ type: 'ticket.changed', visit: next.visit }], state: 'queued' })
    this.wake()
    return true
  }

  /** What can be done for a stuck or failed task. */
  helpFor(task: Task): Help | undefined {
    if (!needsHelp(task.state)) return undefined
    const next = this.#nextFor(task)
    if (next?.type === 'stuck') return { visit: next.visit, canRetry: next.visit !== undefined, hasNextAgent: true, canAddRounds: next.atLimit && next.visit !== undefined }
    return { visit: next?.type === 'failed' || next?.type === 'running' ? next.visit : undefined, canRetry: true, hasNextAgent: next?.type !== 'done', canAddRounds: false }
  }

  /** Goes on with a stuck or failed task: does the visit that went wrong again, or allows more rounds. */
  retry(id: number, { position, by, note, rounds }: Retry): void {
    // Nothing here waits, so the task can't change in between.
    const task = this.#store.get(id)
    if (!task || !needsHelp(task.state)) throw new RetryRefusedError(`task ${id} is ${task?.state ?? 'gone'}, so it needs no help`)
    // It can have been helped from another window, and have failed again since.
    if (task.position !== position) throw new RetryRefusedError(`task ${id} has changed since. Look at it again`)

    const help = this.helpFor(task)
    const visit = help?.visit
    const events: TaskEvent[] = []
    if (rounds !== undefined) {
      if (!help?.canAddRounds || visit === undefined) throw new RetryRefusedError(`task ${id} isn't stuck at a limit`)
      events.push({ type: 'rounds.added', visit, rounds, by, note })
    } else {
      if (!help?.canRetry) throw new RetryRefusedError(`task ${id} can't go on, because no route from the start applies`)
      // Its run couldn't be followed to an end, so nothing says yet that it failed.
      if (visit !== undefined && this.#nextFor(task)?.type === 'running') events.push({ type: 'visit.failed', visit, reason: task.reason ?? 'It was cut off' })
      events.push({ type: 'retried', visit, by, note })
    }
    this.#store.record(id, { events, state: 'queued' })
    this.wake()
  }

  /** Undefined when the task hasn't got a factory version yet, or its saved copy is gone. */
  #nextFor({ id, factoryVersion }: Task): NextStep | undefined {
    const workflow = factoryVersion ? this.#library.get(factoryVersion)?.workflow : undefined
    return workflow && nextStep(workflow, this.#store.history(id))
  }

  /** Starts nothing more. Runs in progress keep going, and the next start of Kiln picks them up. */
  close(): void {
    this.#closed = true
    clearInterval(this.#timer)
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
      .then(
        () => {
          this.#active.delete(task.id)
          this.wake()
        },
        // Only a broken database gets here. The task keeps its last saved state, and the backup check tries again.
        (err: unknown) => {
          this.#active.delete(task.id)
          console.error(`task ${task.id}:`, err)
        },
      )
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
        const change = await this.#publish(task, factory.workflow, history, signal)
        if (!this.#closed) this.#store.record(id, { state: 'done', ...change })
        return
      }
      if (next.type === 'waiting') {
        const { approval, opened } = next
        this.#store.record(id, {
          events: opened ? [] : [{ type: 'approval.opened', ...approval }],
          state: 'waiting',
          reason: approval.question,
        })
        return
      }

      if (next.type === 'unready') {
        const { visit, missing, opened } = next
        const more = missing.length > 1 ? ` (and ${missing.length - 1} more)` : ''
        this.#store.record(id, {
          events: opened ? [] : [{ type: 'ticket.unready', visit, missing }],
          state: 'waiting',
          reason: `The ticket isn't ready: ${missing[0]}${more}`,
        })
        return
      }

      if (next.type === 'asking') {
        this.#store.record(id, { state: 'waiting', reason: next.question })
        return
      }

      if (next.type === 'stuck') {
        this.#store.record(id, { state: 'stuck', reason: next.reason })
        return
      }

      if (next.type === 'failed') {
        this.#store.record(id, { state: 'failed', reason: next.reason })
        return
      }

      const { visit, stage, sentBack, retryOf, corrects, recheckOf, answered, note } = next
      const { repo } = task
      if (next.type === 'start') this.#repositories.restore(repo, worktree)
      const runId = next.type === 'running' ? next.runId : createRunId()
      // Saved before the run exists, so a crash right here can't lose or repeat it.
      if (next.type === 'start') this.#store.record(id, { events: [{ type: 'visit.started', visit, runId, because: retryOf || corrects ? undefined : sentBack?.reason, versions: toolVersions() }] })

      const worker = factory.workers.find(({ name }) => name === stage.worker)
      if (!worker) throw new Error(`there is no worker "${stage.worker}"`)
      const mayAsk = questionsIn(history).filter((asked) => placeOf(asked.visit) === placeOf(visit)).length < stage.maxQuestions
      let result = await runVisit({
        visit,
        stage,
        round: roundOf(stage.name, visit, history),
        mayAsk,
        runId,
        prompt: stagePrompt(task, worker, stage, history, { sentBack, retryOf, corrects, recheckOf, answered, note }, mayAsk),
        model: worker.model,
        worktree,
        taskDir,
        adapter: this.#opts.adapter ?? 'claude-code',
        sandbox: this.#opts.sandbox,
        command: this.#opts.command,
        signal,
      })
      if (this.#closed) return

      let commit: string | undefined
      let files: StageFile[] = []
      if (result.status === 'finished') {
        try {
          // Before anything is moved or committed, so that the agent can go on from its own files.
          const wrong = await falseClaims(stage, result.output, {
            ticket: `${task.title}\n${task.text}`,
            worktree,
            // Compared with the commit before this visit, so it is the same after a stop during the commit.
            changed: async () => (await this.#repositories.changes(repo, worktree, lastCommit(history, task) ?? 'HEAD')).filter((name) => !name.startsWith(`${HANDOVER}/`)),
            handedOver: () => handedOver(worktree, filesDir(taskDir, runId)),
            history,
          })
          if (this.#closed) return
          if (wrong.length > 0) {
            const { output, usage, agent } = result
            const reason = wrong.join('\n')
            if ((corrects?.tries ?? 0) < MAX_CORRECTIONS) {
              this.#store.record(id, { events: [{ type: 'visit.refused', visit, reason, output, usage, agent }] })
              continue
            }
            throw new Error(`its answer still isn't true. ${reason}`)
          }
          files = collectFiles(worktree, filesDir(taskDir, runId), (text) => this.#store.clean(text))
          // Done again after a stop right here, it finds nothing left to commit.
          commit = await this.#repositories.commit(repo, worktree, `${stage.displayName ?? stage.name}: ${task.title}`)
        } catch (err) {
          result = { status: 'failed', usage: result.usage, agent: result.agent, reason: `${stage.name}: ${err instanceof Error ? err.message : String(err)}` }
        }
        if (this.#closed) return
      }
      // It may have failed because the sandbox did, so look before the next task starts.
      if (result.status === 'failed' && this.#opts.adapter !== 'mock') this.#setup = undefined

      if (result.status === 'cancelled') this.#store.record(id, { state: 'cancelled' })
      else if (result.status === 'failed') {
        const { reason, usage, agent } = result
        this.#store.record(id, { events: [{ type: 'visit.failed', visit, reason, usage, agent }], state: 'failed', reason })
      } else if (result.status === 'asked') {
        // What it changed so far stays in the worktree, and is committed when the stage is done.
        const { question, options, usage, agent } = result
        this.#store.record(id, { events: [{ type: 'question.asked', visit, question, options, usage, agent }], state: 'waiting', reason: question })
      } else {
        const { output, usage, agent } = result
        const changed = commit !== lastCommit(history, task) ? commit : undefined
        this.#store.record(id, { events: [{ type: 'visit.finished', visit, output, usage, agent, commit: changed, files: files.length > 0 ? files : undefined }] })
      }
      if (result.status !== 'finished') return
    }
  }

  /** Opens the pull request, or says why there is none. */
  async #publish(task: Task, workflow: Group, history: HistoryEntry[], signal: AbortSignal): Promise<TaskChange> {
    const { repo, branch } = task
    const commit = lastCommit(history, task)
    const reason = whyNoPullRequest(task, history, this.#repositories.sourceOf(repo), this.#github.web)
    if (reason || !branch || !commit) return { reason }
    const text = describePullRequest(task, workflow, history)
    const { url, draft } = await openPullRequest(this.#github, this.#repositories, { repo, branch, commit, text }, signal)
    return { pullRequest: url, events: [{ type: 'pull_request.opened', url, draft }] }
  }

  async #prepare(task: Task, worktree: string, signal: AbortSignal): Promise<Task> {
    if (task.blockedBy.length > 0) throw new Error("it waits for other tasks, which Kiln can't track yet")
    const factory = this.factoryFor(task.repo)
    const { branch, base } = await this.#repositories.createWorktree(task.repo, task.id, worktree, signal)
    return this.#store.record(task.id, { factoryVersion: factory.version, branch, baseCommit: base })
  }
}

const filesDir = (taskDir: string, runId: string) => path.join(taskDir, 'files', runId)

const isOpened = (history: HistoryEntry[], approval: string) =>
  history.some((entry) => entry.type === 'approval.opened' && entry.visit === approval)

const repositoryNames = (factory: Factory) => factory.repositories.map(({ owner, name }) => `${owner}/${name}`)

function summarizeStages({ workflow }: Factory): StageSummary[] {
  if (!workflow) return []
  return summarizeGroup(workflow)
}

function summarizeGroup(group: Group): StageSummary[] {
  return stagesInOrder(group).flatMap((stage) => {
    if (stage.kind === 'shared') return []
    const { name, displayName, gates } = stage
    const approvals = gates.map((gate) => ({ name: gate.name, question: gate.prompt }))
    if (stage.kind === 'work') return [{ name, displayName, worker: stage.worker, approvals }]
    return [{ name, displayName, worker: stage.group.worker, approvals, stages: summarizeGroup(stage.group) }]
  })
}

/** A visit without its counts, such as `delivery/build`. */
const placeOf = (visit: string) => visit.replaceAll(/#\d+/g, '')

/** How often the task has been at this stage, with this visit, over all visits to the groups around it. */
function roundOf(stage: string, visit: string, history: HistoryEntry[]): number {
  const isHere = (name: string) => name.split('/').at(-1)?.split('#')[0] === stage
  return history.filter((entry) => entry.type === 'visit.started' && entry.visit !== visit && isHere(entry.visit)).length + 1
}
