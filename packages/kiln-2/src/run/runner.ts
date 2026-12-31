import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createRunId, runDirFor, type AdapterId } from '@lchase/yak'
import { ROUND } from '../factory/blueprint.js'
import { enterBy } from '../factory/automations.js'
import { FactoryLibrary } from '../factory/library.js'
import { VersionHistory } from '../factory/versions.js'
import type { FactoryChange } from '../factory/changes.js'
import type { FactoryVersion, VersionChange } from '../factory-versions.js'
import { formatProblem } from '../factory/problem.js'
import type { Automation, Factory, Group, WorkStage } from '../factory/types.js'
import { GitHubApi } from '../github.js'
import { missingReleases, PlanRefusedError, reposOf, startedLabel, uncheckedIn, type TicketPlan } from '../plan.js'
import { toolVersions } from '../versions.js'
import { readEarlier } from './earlier-review.js'
import { wrongAssessment, type Assessment } from '../vulnerability.js'
import { issuesOf, wrongDecisions, type Decisions } from '../grouped.js'
import { unfairChanges } from './same-behavior.js'
import { endedDifferently, repeatedChecks, suggestedIn, SUGGESTION, wrongSuggestions, type PickedSuggestions, type RepeatedCheck, type Suggestions } from '../suggested.js'
import { findBotPulls } from './bot-pulls.js'
import { judgedIn, readVerdict, sumUp, testedIn, VERDICT_LABELS, wrongVerdict, type UpdateVerdict } from '../update.js'
import { draftOf, earlierReview, postedIn, postFor } from '../posted-review.js'
import { newsOf, noteFor, postReview } from './post-review.js'
import { drawWorkflow, type WorkflowDetails } from '../workflow.js'
import { ANSWERED, isFinal, isTakenOver, lastCommit, openRound, sinceAsked, ownFailures, pullRequestChecks, TAKEN_OVER, undoneIn, type Answer, type ChangedFile, type ChangeSize, needsHelp, type FactorySummary, type FileDiff, type FollowInfo, type Help, type HistoryEntry, type MainNews, type NewTests, type PlanLimits, type PostedReview, type PullNews, type ReviewComment, type ReviewedPull, type StageFile, type StageSummary, type SetupProblem, type Task, type TaskChange, type TaskChanges, type TaskEvent, type TaskStore, type VisitActivity, placeOf, type CheckResult, type NewTask, type OtherIssue } from '../store.js'
import { allStages, reviewOf, sourcesFor } from '../review.js'
import { riskOf } from '../risk.js'
import { readActivity } from './activity.js'
import { describePullRequest } from './description.js'
import { falseClaims, leftConflicts } from './facts.js'
import { collectFiles, handedOver, typeOf } from './files.js'
import { Imports } from './imports.js'
import { runChecks, type ChecksOptions } from './checks.js'
import { judge, runsTests, type OldCode } from './new-tests.js'
import { isWork, nextStep, nextSteps, stagesInOrder, type CheckStep, type NextStep, type SyncStep, type WorkStep } from './next.js'
import { ProblemGrouping } from './grouping.js'
import { Improving } from './improving.js'
import { Scoring } from './scoring.js'
import { LookBack } from './look-back.js'
import { TicketChecker, ticketStage } from './ticket-check.js'
import { wholeDiff } from './judge.js'
import { PastTasks } from './past.js'
import { releasesFor } from './plan-changes.js'
import { endsWith, planOf, waitsForAnswer, whyHeld } from './plans.js'
import { questionsIn, stagePrompt } from './prompt.js'
import { Follower, idsOf, pullNumber, whatIsLeft } from './follow.js'
import { answersOf, wrongAnswers } from './comments.js'
import { markReady } from './ready.js'
import { isOnlyBehind, isReadyAsked, isRoundAsked, nextRound, ROUND_QUESTION, roundAsked, statusOf } from '../open-pull-request.js'
import { openPullRequest, pushRound, whyNoPullRequest } from './pull-request.js'
import { Repositories } from './repos.js'
import { countRounds, nextNumber } from './rounds.js'
import { isHeldUp, lookAtBlockers } from './blockers.js'
import type { Blocker } from '../sources/source.js'
import { limitsAt, mergeLimits, pausedReason, readLimits, type SessionLimits } from './limits.js'
import { checkpointsFor, checkSandbox, sandboxFor, type SandboxConfig } from './sandbox.js'
import { runVisit, sessionFile, SETUP, STEP, type VisitOptions, type VisitResult } from './visit.js'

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
  /** How long people get to finish their comments on a pull request before a round starts on them. */
  quietMs?: number
  /** Makes this the runner of reruns. */
  reruns?: RerunOptions
  /** Runs a repository's own commands on this computer beside the mock agent, which has no sandbox. Only tests set it. */
  commandsHere?: boolean
  /** Starts yak. Only tests set it. */
  command?: [string, ...string[]]
}

/** What a runner of reruns gets from the one that runs your own tasks. */
export interface RerunOptions {
  /** Has what is known about the limits of your Claude plan. */
  limits: TaskStore
  /** Whether another one may start now. */
  hasRoom: () => boolean
  /** Puts a repository in this folder that has the code up to this commit, and nothing newer. */
  copyCode: (repo: string, commit: string, folder: string, signal: AbortSignal) => Promise<void>
  /** Called when one has ended, or stopped for now. */
  onEnded: () => void
}

export interface AgentVisit extends Omit<VisitOptions, 'adapter' | 'sandbox' | 'commandsHere' | 'command' | 'hidesGitHub'> {
  /** Says in which sandbox. */
  repository?: Factory['repositories'][number]
}

/** Whoever else uses the places of this runner. */
export interface PlaceSharer {
  /** How many it uses now. */
  readonly atWork: number
  /** Called when places may be free that no task of this runner needs. */
  wake: () => void
}

/** What you do with a review of somebody else's pull request. */
export interface ReviewAnswer {
  approval: string
  /** `nothing` ends it without a word on GitHub. `again` has the stage look once more. */
  answer: 'post' | 'nothing' | 'again'
  by: string
  opening?: string
  /** The comments that you keep, by their place in the draft. */
  comments?: { index: number; text: string }[]
  note?: string
  /** The newest commit that you know of, when it isn't the one that was read. */
  seen?: string
}

export interface ApprovalAnswer {
  /** The approval's name, such as `plan#1/plan_ok`. */
  approval: string
  answer: Answer
  /** Who gave it. */
  by: string
  note?: string
  /** For a list of suggestions: the ids of those that become tasks. */
  picked?: string[]
}

export interface RoundAnswer {
  /** The position of the question in the history. */
  asked: number
  answer: 'approve' | 'revise'
  by: string
  note?: string
  /** The replies to post, as you left them. Those that are missing stay with you. */
  replies?: { comment: number; reply: string }[]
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

/** What a ticket says now about what comes before it. */
export interface BlockersNow {
  /** Why it can't wait like this. The rest then doesn't count. */
  trouble?: string
  /** Named as `blockedBy` does. */
  blockers?: Blocker[]
  title?: string
  text?: string
}

const NOTHING_TO_MERGE = "GitHub says that this pull request doesn't fit the main branch any more, but Kiln found nothing new to merge there. It may only be slow to notice."

/** The task can't be helped like this, or no longer. */
export class RetryRefusedError extends Error {
  override name = 'RetryRefusedError'
}

/** Work with unproven criteria was approved without a word on why. */
export class ReasonNeededError extends Error {
  override name = 'ReasonNeededError'
}

/** A reply to a comment that the round isn't about, or one without words. */
export class WrongReplyError extends Error {
  override name = 'WrongReplyError'
}

/** The pull request has commits that you may not have seen. */
export class NewCommitsError extends Error {
  override name = 'NewCommitsError'
}

/** The approval, question or ticket can't be answered, or no longer. */
export class ApprovalClosedError extends Error {
  override name = 'ApprovalClosedError'
}

/** How long GitHub gets to say what is new on a pull request. */
const NEWS_MS = 30_000

/** Who answers for you in a rerun. */
const KILN = 'Kiln'
const DECIDE_YOURSELF = 'Decide this yourself. Go with what you would have recommended, and say in your result what you chose.'

const CANCELLED: TaskChange = { state: 'cancelled' }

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
  readonly #versions: VersionHistory
  readonly #imports: Imports
  readonly #repositories: Repositories
  /** By rerun. */
  readonly #rerunCode = new Map<number, Repositories>()
  readonly #github: GitHubApi
  readonly #follower: Follower
  readonly #lookBack: LookBack
  /** The finished tasks that you keep in sets. */
  readonly past: PastTasks
  /** Judges finished work, for you to see how the factory does. */
  readonly scoring: Scoring
  /** Finds what goes wrong again and again. */
  readonly grouping: ProblemGrouping
  /** Has changes to your factory written against them. */
  readonly improving: Improving
  readonly #limit: number
  readonly #limits: TaskStore
  #sharer: PlaceSharer | undefined
  readonly #tickets: TicketChecker
  /** `end` is what to save when it is cancelled. */
  readonly #active = new Map<number, { cancel: AbortController; ended: Promise<void>; end: TaskChange }>()
  /** The tasks whose review goes out right now. */
  readonly #posting = new Set<number>()
  /** The session of each agent at work, to see how much of your Claude plan is left. */
  readonly #sessions = new Set<string>()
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
    this.#imports = new Imports(path.join(opts.home, 'imports'), opts.repos)
    this.#library = new FactoryLibrary(opts.home, this.#imports.find)
    this.#versions = new VersionHistory(this.#library)
    this.#repositories = new Repositories(path.join(opts.home, 'repos'), opts.repos)
    this.#github = opts.github ?? new GitHubApi()
    this.#follower = new Follower({
      store: opts.store,
      github: this.#github,
      catchUp: (task, pull, signal) => this.#catchUp(task, pull, signal),
      roundsFor: (task) => {
        const { maxRounds: max, comments } = this.#factoryOf(task) ?? {}
        return max === undefined ? undefined : { max, comments }
      },
      stopRound: (task, round, change) => this.#stopRound(task, round, change),
      onQueued: () => this.wake(),
      checkEveryMs: opts.checkEveryMs,
      quietMs: opts.quietMs,
    })
    this.#lookBack = new LookBack({ store: opts.store, repositories: this.#repositories, names: () => repositoryNames(this.#newest().factory) })
    this.past = new PastTasks({ store: opts.store, repositories: this.#repositories, names: () => repositoryNames(this.#newest().factory) })
    this.scoring = new Scoring({
      store: opts.store,
      repositories: this.#repositories,
      dir: path.join(opts.home, 'scores'),
      newest: () => this.#newest().factory,
      factoryOf: (task) => this.#factoryOf(task),
      planLimits: () => this.planLimits(),
      runAgent: (visit) => this.runAgent(visit),
      activityOf: (task, visit) => this.activityOf(task, visit),
      onEnd: () => this.wake(),
    })
    this.grouping = new ProblemGrouping({
      store: opts.store,
      dir: path.join(opts.home, 'groupings'),
      newest: () => this.#newest().factory,
      planLimits: () => this.planLimits(),
      runAgent: (visit) => this.runAgent(visit),
      onEnd: () => this.wake(),
    })
    this.improving = new Improving({
      store: opts.store,
      dir: path.join(opts.home, 'improvements'),
      newest: () => {
        const { factory } = this.#newest()
        return { factory, folder: this.#library.folder(factory.version) }
      },
      factoryDir: opts.factoryDir,
      read: () => this.#library.refresh(opts.factoryDir),
      grouping: this.grouping,
      planLimits: () => this.planLimits(),
      runAgent: (visit) => this.runAgent(visit),
      onEnd: () => this.wake(),
    })
    this.#limit = opts.tasksAtOnce ?? 3
    this.#limits = opts.reruns?.limits ?? opts.store
    this.#tickets = new TicketChecker({
      store: opts.store,
      repositories: this.#repositories,
      dir: path.join(opts.home, 'ticket-checks'),
      factoryFor: (repo, automation) => this.factoryFor(repo, automation),
      folderOf: ({ version }) => this.#library.folder(version),
      sessions: this.#sessions,
      onLimits: (limits, status) => this.#learnLimits(limits, status),
      onEnd: () => this.wake(),
      adapter: opts.adapter ?? 'claude-code',
      sandbox: opts.sandbox,
      commandsHere: opts.commandsHere,
      command: opts.command,
    })
    this.#checkSetup = opts.checkSetup ?? (async () => checkSandbox(checkpointsFor(this.#library.refresh(opts.factoryDir).factory?.repositories ?? [], opts.sandbox)))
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

  /** The same for the page that draws it, with everything about each stage. */
  workflow(): WorkflowDetails {
    const { factory, problems } = this.#newest()
    return { ...drawWorkflow(factory), problems }
  }

  /** Every version of the factory that a task ran on, oldest first, and the newest. */
  versions(): FactoryVersion[] {
    this.#library.refresh(this.#opts.factoryDir)
    return this.#versions.list(this.#store.factoryVersions(), this.#store.factoryNames())
  }

  /** Where the files of a version are. Undefined when Kiln has no copy of it. */
  folderOf(version: string): string | undefined {
    return this.#library.get(version) && this.#library.folder(version)
  }

  /** What changed from one version to another. Undefined when Kiln has no copy of one of them. */
  versionChange(from: string, to: string): Promise<VersionChange | undefined> {
    return this.#versions.between(from, to)
  }

  /** The same in words only. */
  changesBetween(from: string, to: string): FactoryChange[] | undefined {
    return this.#versions.changesBetween(from, to)
  }

  /** The changed lines of one of its files. */
  async versionDiff(from: string, to: string, file: string): Promise<FileDiff | undefined> {
    const diff = await this.#versions.diffOf(from, to, file)
    return diff && { ...diff, text: this.#store.clean(diff.text) }
  }

  /** The kinds of work that Kiln finds by itself. Throws when Kiln can't run the factory. */
  automations(): Automation[] {
    return this.#newest().factory.automations
  }

  /** The stages of the version that a task runs on. */
  stagesOf(task: Task): StageSummary[] {
    const factory = this.#factoryOf(task)
    return factory ? summarizeStages(factory) : []
  }

  /** A round on the task's open pull request, as a stage that holds its stages. */
  roundOf(task: Task): StageSummary | undefined {
    const round = this.#factoryOf(task)?.round
    return round && { name: ROUND, worker: round.worker, approvals: [], stages: summarizeGroup(round) }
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

  /** What the task changed so far, or only what one round on its pull request did. */
  async changesOf(task: Task, round?: number): Promise<TaskChanges> {
    const range = this.#rangeOf(task, round)
    const files = range ? await this.#codeOf(task).filesBetween(task.repo, ...range) : []
    return { files, risk: riskOf(files) }
  }

  /** The changed lines of one file. Undefined when the task didn't change it. */
  async diffOf(task: Task, name: string, round?: number): Promise<FileDiff | undefined> {
    const range = this.#rangeOf(task, round)
    if (!range) return undefined
    const file = (await this.#codeOf(task).filesBetween(task.repo, ...range)).find((changed) => changed.name === name)
    if (!file) return undefined
    const diff = await this.#codeOf(task).diffOf(task.repo, ...range, file)
    return { ...diff, text: this.#store.clean(diff.text) }
  }

  /** Gives somebody who judges the task's result a copy of the code, and the whole change as one text. */
  async copyForJudge(task: Task, folder: string, signal: AbortSignal): Promise<string> {
    const [from, to] = this.#rangeOf(task)!
    const code = this.#codeOf(task)
    await code.createCopy(task.repo, folder, await code.inOneStep(task.repo, from, to, 'The result', signal), signal)
    return wholeDiff(await code.filesBetween(task.repo, from, to), (file) => code.diffOf(task.repo, from, to, file))
  }

  /** Runs an agent that belongs to no stage of the factory, in the sandbox like all others and without GitHub. */
  async runAgent({ repository, ...visit }: AgentVisit): Promise<VisitResult> {
    const session = sessionFile({ cwd: visit.worktree, runId: visit.runId, runsDir: path.join(visit.taskDir, 'runs') })
    const { adapter = 'claude-code', sandbox, commandsHere, command } = this.#opts
    this.#sessions.add(session)
    const result = await runVisit({ ...visit, adapter, sandbox: sandboxFor(repository, sandbox), commandsHere, command, hidesGitHub: true }).finally(() => this.#sessions.delete(session))
    if (!this.#closed && result.status !== 'cancelled' && result.limits && (result.agent || result.status === 'paused')) this.#learnLimits(result.limits, result.status)
    return result
  }

  /** What the agent of a visit did so far. Undefined when there was no such visit. */
  activityOf(task: Task, visit: string): VisitActivity | undefined {
    const started = this.#store.history(task.id).find((e) => e.type === 'visit.started' && e.visit === visit)
    if (started?.type !== 'visit.started') return undefined
    const runDir = path.join(this.#opts.home, 'tasks', String(task.id), 'runs', started.runId)
    return readActivity(runDir, { setup: SETUP, agent: STEP }, (text) => this.#store.clean(text))
  }

  /** From where the task or the round started to its newest commit. */
  #rangeOf(task: Task, round?: number): [string, string] | undefined {
    const history = this.#store.history(task.id)
    const started = history.find((entry) => entry.type === 'round.started' && entry.round === round)
    if (round !== undefined && started?.type !== 'round.started') return undefined
    const end = history.findIndex((entry) => entry.type === 'round.finished' && entry.round === round)
    const from = started?.type === 'round.started' ? started.commit : task.baseCommit
    const newest = lastCommit(end === -1 ? history : history.slice(0, end + 1), task)
    return from && newest && newest !== from ? [from, newest] : undefined
  }

  /** What is new on the main branch, for a task that waits. */
  async mainNews(task: Task): Promise<MainNews | undefined> {
    const next = this.#nextFor(task)
    if (next?.type === 'waiting' && next.skipsMain) return undefined
    const newest = lastCommit(this.#store.history(task.id), task)
    return task.baseCommit && newest ? this.#repositories.mainNews(task.repo, task.baseCommit, newest) : undefined
  }

  /** The newest valid factory, as a task of this kind goes through it. Throws when it can't run one for this repository. */
  factoryFor(repo: string, automation?: string): Factory {
    const { factory } = this.#newest()
    const names = repositoryNames(factory)
    if (!names.includes(repo)) throw new Error(`the factory doesn't list the repository "${repo}". It has: ${names.join(', ')}`)
    return enterBy(factory, automation)
  }

  /** Picks up everything that Kiln left when it stopped, then checks again now and then in case a change was missed. */
  start(): void {
    // Starts to fetch the skills that the factory takes from elsewhere, before a task needs them.
    if (!this.#opts.reruns) this.#library.refresh(this.#opts.factoryDir)
    this.wake()
    // Nothing of a rerun is on GitHub.
    if (!this.#opts.reruns) {
      this.#follower.start()
      this.#lookBack.start()
    }
    this.#timer = setInterval(() => {
      // Fixed in the meantime, perhaps.
      if (this.#setup?.length) this.#setup = undefined
      try {
        // An agent can work for long, and others use the same plan.
        for (const session of this.#sessions) this.#noteLimits(readLimits(session).windows)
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
    const plans = this.#store.plans()
    this.#endWithPlans(plans)
    for (const task of this.#store.inState('blocked')) this.#reconsider(task, planOf(task, plans), { blockers: task.blockedBy.map((key) => ({ key, state: 'open' })) })
    // Tasks that were running when Kiln stopped come first, and already have their place.
    for (const task of this.#store.inState('running')) if (!this.#active.has(task.id)) this.#begin(task)
    // Nothing new starts where agents can't be kept in their sandbox.
    if (!this.#setup) return this.#lookAtSetup()
    if (this.#setup.length > 0) return
    // Then tasks that already did some work, such as one whose approval was just answered.
    const isPaused = this.planLimits().pause !== undefined
    // While a limit is used up or its plan is paused, only what needs no agent goes on, such as opening the pull request that you approved.
    const held = new Set(plans.filter((plan) => plan.approved && whyHeld(plan, this.#store) !== undefined).flatMap(({ tickets }) => tickets.map(({ key }) => key)))
    const isHeld = (task: Task) => held.has(task.dedupeKey) || this.#store.isKindPaused(task)
    for (const key of plans.flatMap((plan) => waitsForAnswer(plan, this.#store))) held.add(key)
    const queued = this.#store.inState('queued').filter((task) => (this.#needsNoAgent(task) ? !isHeld(task) : (!isPaused && !isHeld(task)) || (task.factoryVersion !== undefined && !this.#stepsFor(task).some(({ type }) => type === 'start'))))
    const fresh = queued.filter((task) => this.#isNew(task))
    // What others ask of you comes after your own work.
    const isAsked = ({ pull }: Task) => pull !== undefined && !pull.byHand
    for (const task of [...queued.filter((t) => !fresh.includes(t)), ...fresh.filter((t) => !isAsked(t)), ...fresh.filter(isAsked)]) {
      if (!(this.#opts.reruns?.hasRoom() ?? this.freePlaces > 0)) break
      if (!this.#active.has(task.id)) this.#begin(task)
    }
    // Reading tickets for a plan that hasn't started comes last.
    this.#tickets.wake(isPaused ? 0 : this.freePlaces)
    this.#sharer?.wake()
    if (this.#opts.reruns) return
    this.scoring.wake()
    this.grouping.wake()
    this.improving.wake()
  }

  /** Lets something else use the places that your own tasks don't need. */
  share(sharer: PlaceSharer): void {
    this.#sharer = sharer
  }

  /** How many tasks it works on now. */
  get atWork(): number {
    return this.#active.size + this.#tickets.size
  }

  get freePlaces(): number {
    return this.#limit - this.atWork - (this.#sharer?.atWork ?? 0)
  }

  /** Kiln first runs the repository's checks on an update, so no limit of your Claude plan matters yet. */
  #needsNoAgent({ id, pull }: Task): boolean {
    return pull?.isUpdate === true && !testedIn(this.#store.history(id))
  }

  /** Nothing was done for it yet, or only for an earlier review. */
  #isNew({ id, factoryVersion, pull }: Task): boolean {
    if (!factoryVersion) return true
    return pull !== undefined && this.#store.history(id).findLast(({ type }) => type === 'review.asked' || type === 'pull_request.fetched')?.type === 'review.asked'
  }

  /** Cancels what is left of the plans that you ended. Done here, so that a stop halfway leaves nothing behind. */
  #endWithPlans(plans: TicketPlan[]): void {
    for (const plan of plans.filter(({ ended }) => ended)) {
      for (const { id } of endsWith(plan, this.#store)) {
        const active = this.#active.get(id)
        if (!active) this.#store.record(id, CANCELLED)
        else {
          active.end = CANCELLED
          active.cancel.abort()
        }
      }
    }
  }

  /** Whether an agent can check the tickets of this plan before their tasks start. */
  canCheckTickets({ repo, source }: TicketPlan): boolean {
    try {
      return ticketStage(this.factoryFor(repo, source?.automation)) !== undefined
    } catch {
      return false
    }
  }

  /** Has an agent read every ticket of the plan that none has read as it is now. */
  checkTickets(plan: TicketPlan): void {
    if (plan.approved) throw new PlanRefusedError(startedLabel(plan.approved))
    if (!ticketStage(this.factoryFor(plan.repo, plan.source?.automation))) throw new PlanRefusedError("The factory's workflow doesn't start with a stage that checks the ticket")
    const tasks = Object.fromEntries(plan.tickets.flatMap(({ key }) => this.#store.byKey(key) ?? []).map((task) => [task.dedupeKey, task]))
    for (const { key } of uncheckedIn(plan, tasks)) this.#store.savePlanCheck(plan.id, key, { state: 'waiting' })
    this.wake()
  }

  /** Saves whether a task that hasn't started still has to wait. False when that is as before. */
  #reconsider(task: Task, plan: TicketPlan | undefined, { trouble, blockers, title = task.title, text = task.text }: BlockersNow): boolean {
    const missing = plan ? missingReleases(plan, task.dedupeKey) : []
    const known = plan?.doneOutside ?? []
    // Only its source can tell that such work is done, and only now and then.
    const doneOutside = [...new Set([...known, ...(blockers ?? []).flatMap(({ key, state }) => (state === 'done' && missing.includes(key) && !this.#store.byKey(key) ? [key] : []))])]
    if (plan && doneOutside.length > known.length) this.#store.notePlan(plan.id, { doneOutside })
    const change: TaskChange = trouble !== undefined ? { state: 'stuck', reason: trouble } : { title, text, ...lookAtBlockers(blockers ?? [], (key) => this.#store.byKey(key), { missing, doneOutside }) }
    // In a plan, one question is about all that waits for the same thing. See `lostIn`.
    const isTaskLost = blockers?.some(({ key }) => {
      const other = this.#store.byKey(key)
      return other && isFinal(other.state) && other.state !== 'done'
    })
    if (isTaskLost && change.state === 'stuck' && plan && !plan.ended) change.state = 'blocked'
    const isSame = change.state === task.state && change.reason === task.reason && title === task.title && text === task.text
    if (!isSame) this.#store.record(task.id, change)
    return !isSame
  }

  /** The tasks from this source that wait for other work. */
  waitingForOthers(source: string): Task[] {
    return [...this.#store.inState('blocked'), ...this.#store.inState('stuck').filter(isHeldUp)].filter((task) => task.source === source)
  }

  /** Takes over what the task's ticket says now. False when nothing changed, or the task has started meanwhile. */
  changeBlockers(id: number, now: BlockersNow): boolean {
    const task = this.#store.get(id)
    if (!task || (task.state !== 'blocked' && !isHeldUp(task))) return false
    const clean = (words?: string) => (words === undefined ? undefined : this.#store.clean(words))
    const hasChanged = this.#reconsider(task, planOf(task, this.#store.plans()), { ...now, trouble: clean(now.trouble), title: clean(now.title), text: clean(now.text) })
    if (hasChanged) this.wake()
    return hasChanged
  }

  /** How many tasks run at the same time. */
  get tasksAtOnce(): number {
    return this.#limit
  }

  /** The limits of your Claude plan, as far as agents reported them and they still hold. */
  planLimits(): PlanLimits {
    return limitsAt(this.#limits.planLimits(), new Date())
  }

  /** Goes on although a limit was hit, for example because you have more now. False when nothing is paused. */
  goOn(): boolean {
    const { pause, windows } = this.planLimits()
    if (!pause) return false
    // It would only say again how full it was.
    this.#limits.savePlanLimits({ windows: windows.filter(({ limit }) => limit !== pause.limit) })
    this.wake()
    return true
  }

  #noteLimits(windows: PlanLimits['windows'], hit?: PlanLimits['pause']): void {
    if (windows.length > 0 || hit) this.#limits.savePlanLimits(mergeLimits(this.planLimits(), windows, hit))
  }

  /** Takes over what a visit says once it has ended. */
  #learnLimits({ windows, hit }: SessionLimits, status: string): void {
    // An agent that did its work and heard of no limits has an API key.
    if (status === 'finished' && windows.length === 0 && this.#limits.planLimits().windows.length > 0) this.#limits.savePlanLimits({ windows: [] })
    // One that got over the limit, by waiting or with extra usage, is no reason to stop the others.
    this.#noteLimits(windows, status === 'paused' ? hit : undefined)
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

  /** Looks once at every open pull request. Never throws. */
  async follow(): Promise<void> {
    await this.#follower.look()
  }

  /** How following a task's pull request is going. */
  followInfo({ id }: Task): FollowInfo {
    return this.#follower.info(id)
  }

  /** Stops the task and everything running for it. False when it had already ended. `reason` is for when it wasn't you. */
  async cancel(id: number, reason?: string): Promise<boolean> {
    const active = this.#active.get(id)
    const end = { ...CANCELLED, reason }
    if (active) {
      active.end = end
      active.cancel.abort()
      await active.ended
      return this.#store.get(id)?.state === 'cancelled'
    }
    const task = this.#store.get(id)
    if (!task || isFinal(task.state)) return false
    this.#store.record(id, end)
    this.wake()
    return true
  }

  /** Ends an update that waits with its verdict, because you have seen it. False when it doesn't. New commits bring it back. */
  putAside(id: number, by: string): boolean {
    return this.#endJudged(id, 'Put aside', [{ type: 'update.put_aside', by }])
  }

  /** Ends a task because what it is about is over. */
  async end(id: number, reason: string): Promise<void> {
    if (!this.#endJudged(id, reason)) await this.cancel(id, reason)
  }

  #endJudged(id: number, outcome: string, events: TaskEvent[] = []): boolean {
    const task = this.#store.get(id)
    const judged = task?.state === 'waiting' ? judgedIn(this.#store.history(id)) : undefined
    if (!judged) return false
    this.#store.record(id, { events, state: 'done', outcome, reason: `The verdict was: ${VERDICT_LABELS[judged.verdict]}.` })
    this.wake()
    return true
  }

  /** Leaves the pull request to you, and drops the round that is open. False when the task has none that Kiln follows. */
  async takeOver(id: number, by: string): Promise<boolean> {
    const task = this.#store.get(id)
    if (!task?.pullRequest || isFinal(task.state)) return false
    const taken: TaskEvent = { type: 'pull_request.taken_over', by }
    const change: TaskChange = { state: 'in_review', reason: TAKEN_OVER, events: [taken] }
    const open = openRound(this.#store.history(id))
    if (open) await this.#stopRound(task, open.round, { ...change, events: [{ type: 'round.finished', round: open.round, commit: open.commit, result: 'stopped' }, taken] })
    // The round can have ended by itself just before, and the pull request too.
    const now = this.#store.get(id)
    if (this.#closed || !now || isFinal(now.state)) return false
    if (!isTakenOver(this.#store.history(id))) this.#store.record(id, change)
    return true
  }

  /** Saves whether the draft is ready for review, and tells GitHub when it is. Throws `ApprovalClosedError` when Kiln doesn't ask that now. */
  async answerReady(id: number, { isReady, by }: { isReady: boolean; by: string }): Promise<void> {
    const task = this.#askedForReady(id)
    const commit = lastCommit(this.#store.history(id), task) ?? ''
    if (isReady) await markReady(this.#github, task.repo, pullNumber(task), commit)
    if (this.#closed) return
    // Someone else can have answered while GitHub did.
    this.#askedForReady(id)
    const events: TaskEvent[] = [{ type: 'pull_request.ready_answered', commit, by, isReady }]
    if (isReady) events.push({ type: 'pull_request.status', ...statusOf(this.#store.history(id)), draft: false })
    this.#store.record(id, { state: 'in_review', events })
  }

  /** Saves what you say to a round that answers people. Kiln then pushes and replies, or has the round's stages do it again. */
  answerRound(id: number, { asked, answer, by, note, replies = [] }: RoundAnswer): void {
    // Nothing here waits, so no other answer can come in between.
    const task = this.#store.get(id)
    const history = this.#store.history(id)
    const question = roundAsked(history)
    if (!task || !isRoundAsked(task, history) || question?.type !== 'round.asked' || question.position !== asked) {
      throw new ApprovalClosedError(`task ${id} doesn't ask this any more. Look at it again`)
    }
    const texts = new Map(replies.map(({ comment, reply }) => [comment, reply.trim()]))
    const answers = question.answers.flatMap((drafted) => {
      const reply = texts.get(drafted.comment)
      return reply ? [{ ...drafted, reply }] : []
    })
    if (answer === 'approve' && answers.length !== texts.size) throw new WrongReplyError('each reply needs a text and one of the comments that this round answers')
    this.#store.record(id, { events: [{ type: 'round.answered', round: question.round, answer, by, note, answers: answer === 'approve' ? answers : undefined }], state: 'queued' })
    this.wake()
  }

  #askedForReady(id: number): Task {
    const task = this.#store.get(id)
    if (!task || !isReadyAsked(task, this.#store.history(id))) throw new ApprovalClosedError(`task ${id} doesn't ask whether its pull request is ready any more. Look at it again`)
    return task
  }

  /** Looks now whether merged work was undone. */
  lookBack(now?: Date): Promise<void> {
    return this.#lookBack.look(now)
  }

  /** Notes that Kiln's work wasn't the reason for undoing it, or that it was. False when it wasn't undone. */
  excuse(id: number, by: string, isExcused: boolean): boolean {
    const { undone, isExcused: before = false } = undoneIn(this.#store.history(id))
    if (!undone) return false
    if (isExcused !== before) this.#store.record(id, { events: [{ type: 'undone.excused', by, isExcused }] })
    return true
  }

  /** Kiln goes on with the pull request as it is now. False when you didn't have it. */
  handBack(id: number, by: string): boolean {
    const task = this.#store.get(id)
    if (!task || isFinal(task.state) || !isTakenOver(this.#store.history(id))) return false
    this.#store.record(id, { state: 'in_review', events: [{ type: 'pull_request.handed_back', by }] })
    void this.#follower.look()
    return true
  }

  /** Does nothing when the round has ended by itself meanwhile. */
  async #stopRound({ id }: Task, round: number, change: TaskChange): Promise<void> {
    const isOpen = () => {
      const open = openRound(this.#store.history(id))
      return open?.round === round ? open : undefined
    }
    // What it merged is dropped too.
    const { update, base } = isOpen() ?? {}
    const end: TaskChange = update ? { baseCommit: base, ...change } : change
    const active = this.#active.get(id)
    if (active) {
      active.end = end
      active.cancel.abort()
      await active.ended
    }
    if (this.#closed) return
    const task = this.#store.get(id)
    if (task && !isFinal(task.state) && isOpen()) this.#store.record(id, end)
  }

  /**
   * Saves the answer to an open approval, then goes on with the task or ends
   * it. Only the first answer counts: later ones throw `ApprovalClosedError`.
   */
  answer(id: number, { approval, answer, by, note, picked }: ApprovalAnswer, review: { posted?: PostedReview; dropped?: ReviewComment[] } = {}): void {
    // Nothing here waits, so no other answer can come in between.
    const { task, history } = this.#askedFor(id, approval)
    const sources = answer === 'approve' && !note ? sourcesFor(allStages({ stages: this.stagesOf(task), round: this.roundOf(task) }), approval) : undefined
    const unproven = sources ? reviewOf(history, sources).unproven : []
    if (unproven.length > 0) throw new ReasonNeededError(`Say in the note why you approve this without proof for: ${unproven.map(({ text }) => text).join('; ')}`)

    const made = suggestedIn(history, aboutOf(approval))
    const { suggested, adds } = made && answer === 'approve' ? this.#pick(task, approval, made.list, picked) : {}
    this.#store.record(id, {
      adds,
      events: [{ type: 'approval.answered', visit: approval, answer, by, note, ...review, suggested }],
      ...(answer === 'reject' ? { state: 'rejected', reason: note } : { state: 'queued' }),
    })
    this.wake()
  }

  /** Makes a task of each suggestion that you ticked. */
  #pick({ id, repo }: Task, approval: string, { items }: Suggestions, picked: string[] | undefined): { suggested: PickedSuggestions; adds: NewTask[] } {
    if (!picked) throw new ReasonNeededError('Say in "picked" which ones become tasks, by their ids. An empty list turns all of them down')
    const unknown = picked.filter((other) => !items.some((item) => item.id === other))
    if (unknown.length > 0) throw new ReasonNeededError(`The list has no ${unknown.join(', ')}`)
    const workflow = this.factoryFor(repo).name
    const chosen = items.filter((item) => picked.includes(item.id)).map((item) => ({ ...item, key: `${SUGGESTION}:${id}/${approval}/${items.indexOf(item) + 1}` }))
    return {
      suggested: { picked: chosen.map(({ id: name, title, key }) => ({ id: name, title, key })), turnedDown: items.filter((item) => !picked.includes(item.id)).map(({ id: name, title }) => ({ id: name, title })) },
      adds: chosen.map(({ title, text, check, test, key }) => ({ source: SUGGESTION, dedupeKey: key, repo, title, text: check && test ? `${text}\n\nThe test: ${test}\n\nIt ended differently on the same code when Kiln ran this several times: ${check}` : text, workflow })),
    }
  }

  /** The task and its history. Throws when this approval isn't open. */
  #askedFor(id: number, approval: string): { task: Task; history: HistoryEntry[] } {
    const history = this.#store.history(id)
    const earlier = history.find((e) => e.type === 'approval.answered' && e.visit === approval)
    if (earlier?.type === 'approval.answered') throw new ApprovalClosedError(`${earlier.by} already ${ANSWERED[earlier.answer]} this`)
    const task = this.#store.get(id)
    if (task?.state !== 'waiting') throw new ApprovalClosedError(`task ${id} is ${task?.state ?? 'gone'}, so it has no open approval`)
    if (!isOpened(history, approval)) throw new ApprovalClosedError(`task ${id} has no approval "${approval}"`)
    return { task, history }
  }

  /** What is new on the pull request that the task is about, since Kiln read it. */
  async pullNews(task: Task): Promise<PullNews | undefined> {
    const commit = lastCommit(this.#store.history(task.id), task)
    return task.pull && commit !== undefined ? newsOf(this.#github, task, commit, AbortSignal.timeout(NEWS_MS)) : undefined
  }

  /**
   * Posts the review as you left it, ends without posting, or has the stage look again. What GitHub refuses changes nothing
   * here, so that you can try again. Throws `NewCommitsError` until you have `seen` the newest commit.
   */
  async answerReview(id: number, { approval, answer, by, opening = '', comments = [], note = '', seen }: ReviewAnswer): Promise<void> {
    const { task, history } = this.#askedFor(id, approval)
    const sources = task.pull && postFor(this.stagesOf(task), approval)
    if (!sources) throw new ApprovalClosedError(`"${approval}" of task ${id} doesn't ask about a review to post`)
    const { comments: drafted } = draftOf(history, aboutOf(approval), sources)
    const kept = new Map(comments.map(({ index, text }) => [index, text.trim()]))
    if (kept.size !== comments.length || [...kept].some(([index, text]) => !drafted[index] || text === '')) throw new WrongReplyError('each comment needs a text, and the index of one that the review has')
    if (answer === 'again') return this.answer(id, { approval, answer: 'revise', by, note: noteFor(note.trim(), drafted, kept) || 'Look at all of it once more.' })
    if (answer === 'nothing') return this.answer(id, { approval, answer: 'approve', by }, { dropped: drafted })
    if (kept.size === 0 && opening.trim() === '') throw new WrongReplyError('there is nothing to post. Keep a comment, or write how the review begins')

    if (this.#posting.has(id)) throw new ApprovalClosedError(`the review of task ${id} is being posted already`)
    this.#posting.add(id)
    try {
      const commit = lastCommit(history, task)!
      const news = await newsOf(this.#github, task, commit, AbortSignal.timeout(NEWS_MS))
      if (news?.ended) throw new ApprovalClosedError(`pull request #${task.pull!.number} was ${news.ended}, so nothing was posted`)
      if (news && news.commit !== seen) throw new NewCommitsError('New commits came in while you read, so nothing was posted yet. Post it anyway, or ask for another look at the newest code')
      const review = { opening: opening.trim(), commit, comments: [...kept].sort(([a], [b]) => a - b).map(([index, text]) => ({ ...drafted[index]!, text })) }
      const posted = this.#store.cleanAll(review)
      const done = await postReview(this.#github, task, approval, posted, AbortSignal.timeout(NEWS_MS))
      const answered = { approval, answer: 'approve' as const, by }
      const dropped = drafted.filter((_, index) => !kept.has(index))
      // It can have ended meanwhile. What went out is noted all the same.
      if (this.#store.get(id)?.state === 'waiting') this.answer(id, answered, { posted: done, dropped })
      else this.#store.record(id, { events: [{ type: 'approval.answered', visit: approval, answer: 'approve', by, posted: done, dropped }] })
    } finally {
      this.#posting.delete(id)
    }
  }

  /** Saves your answer to an agent's question, then has the same stage go on. Only the first answer counts. */
  reply(id: number, { question, answer, by }: Reply): void {
    // Nothing here waits, so no other answer can come in between.
    const history = this.#store.history(id)
    const earlier = history.find((e) => e.type === 'question.answered' && e.visit === question)
    if (earlier?.type === 'question.answered') throw new ApprovalClosedError(`${earlier.by} already answered this: ${earlier.answer}`)
    const task = this.#store.get(id)
    const isAsked = sinceAsked(history).some((e) => e.type === 'question.asked' && e.visit === question)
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
  changeTicket(id: number, now: { title: string; text: string; /** Those in the same task, as they are now. */ others?: OtherIssue[] }): boolean {
    const task = this.#store.get(id)
    const next = task?.state === 'waiting' ? this.#nextFor(task) : undefined
    const { title, text, others } = this.#store.cleanAll(now)
    if (!task || next?.type !== 'unready') return false
    const isSame = (task.firstTitle ?? task.title) === title && task.text === text && (others === undefined || isDeepStrictEqual(others, task.others))
    if (isSame) return false
    // A group has a title of its own.
    this.#store.record(id, { ...(task.firstTitle === undefined ? { title } : { firstTitle: title }), text, others, events: [{ type: 'ticket.changed', visit: next.visit }], state: 'queued' })
    this.wake()
    return true
  }

  /** What can be done for a stuck or failed task. */
  helpFor(task: Task): Help | undefined {
    if (!needsHelp(task.state) || task.rerun) return undefined
    if (isHeldUp(task)) return { canRetry: true, hasNextAgent: true, canAddRounds: false, startsAnyway: true }
    const history = this.#store.history(task.id)
    if (task.pullRequest && !openRound(history)) {
      const maxRounds = this.#factoryOf(task)?.maxRounds
      if (maxRounds === undefined) return { canRetry: false, hasNextAgent: true, canAddRounds: false, startsRound: true }
      const { count, limit } = countRounds(history, maxRounds)
      return { canRetry: count < limit, hasNextAgent: true, canAddRounds: count >= limit, startsRound: true }
    }
    const next = this.#nextFor(task)
    if (next?.type === 'stuck') return { visit: next.visit, canRetry: next.visit !== undefined, hasNextAgent: true, canAddRounds: next.atLimit && next.visit !== undefined }
    // Only the checks are done again, and not the stage.
    if (next?.type === 'check' || (next?.type === 'failed' && next.ofChecks)) return { canRetry: true, hasNextAgent: true, canAddRounds: false }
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
    if (help?.startsRound && (rounds === undefined ? help.canRetry : help.canAddRounds)) {
      const history = this.#store.history(id)
      const commit = lastCommit(history, task)
      if (!commit) throw new RetryRefusedError(`task ${id} has no commit to go on from`)
      const { comments, needsApproval, update } = nextRound(history)
      events.push(rounds === undefined ? { type: 'retried', by, note } : { type: 'rounds.added', rounds, by, note }, { type: 'round.started', round: nextNumber(history), commit, comments: idsOf(comments), needsApproval, update: update ?? (isOnlyBehind(task, history) ? 'behind' : undefined), base: task.baseCommit })
    } else if (rounds !== undefined) {
      if (!help?.canAddRounds || visit === undefined) throw new RetryRefusedError(`task ${id} isn't stuck at a limit`)
      events.push({ type: 'rounds.added', visit, rounds, by, note })
    } else {
      if (help?.startsRound) throw new RetryRefusedError(help.canAddRounds ? `task ${id} is at its limit of rounds. Say in "rounds" how many more it may have` : `task ${id} has no rounds in its factory`)
      if (!help?.canRetry) throw new RetryRefusedError(`task ${id} can't go on, because no route from the start applies`)
      // Its run couldn't be followed to an end, so nothing says yet that it failed.
      for (const step of this.#stepsFor(task)) {
        if (step.type === 'running') events.push({ type: 'visit.failed', visit: step.visit, reason: task.reason ?? 'It was cut off' })
        // Next to each other, more than one can have failed.
        if (step.type === 'running' || step.type === 'failed') events.push({ type: 'retried', visit: step.type === 'failed' && step.ofChecks ? undefined : step.visit, by, note })
      }
      if (events.length === 0) events.push({ type: 'retried', visit, by, note })
    }
    this.#store.record(id, { events, state: 'queued', ...(help?.startsAnyway && { blockedBy: [] }) })
    this.wake()
  }

  /** Undefined when the task hasn't got a factory version yet, or its saved copy is gone. */
  #nextFor(task: Task): NextStep | undefined {
    const { workflow, round } = this.#factoryOf(task) ?? {}
    return workflow && nextStep(workflow, this.#store.history(task.id), this.#hasChecks(task), round)
  }

  #stepsFor(task: Task): NextStep[] {
    const { workflow, round } = this.#factoryOf(task) ?? {}
    return workflow ? nextSteps(workflow, this.#store.history(task.id), this.#hasChecks(task), round) : []
  }

  /** Whether Kiln checks the work itself. The mock agent has no sandbox, and a repository's commands never run outside one. */
  #hasChecks(task: Task, factory = this.#factoryOf(task)): boolean {
    // It changes nothing.
    if (task.pull) return false
    if (this.#opts.adapter === 'mock' && !this.#opts.commandsHere) return false
    return repositoryIn(factory, task.repo)?.checks !== undefined
  }

  /** The version that the task runs on. */
  #factoryOf({ factoryVersion, automation, pull }: Task): Factory | undefined {
    const saved = factoryVersion ? this.#library.get(factoryVersion) : undefined
    const factory = saved && enterBy(saved, automation)
    return pull && factory?.workflow ? { ...factory, workflow: { ...factory.workflow, readsOnly: true } } : factory
  }

  /** Starts nothing more. Runs in progress keep going, and the next start of Kiln picks them up. */
  close(): void {
    this.#closed = true
    this.#follower.close()
    this.#lookBack.close()
    this.scoring.close()
    this.grouping.close()
    this.improving.close()
    this.#tickets.close()
    clearInterval(this.#timer)
  }

  /** Resolves when nothing is running. */
  async idle(): Promise<void> {
    while (this.#active.size + this.#tickets.size > 0) await Promise.all([...[...this.#active.values()].map(({ ended }) => ended), this.#tickets.idle()])
    await this.scoring.idle()
    await this.grouping.idle()
    await this.improving.idle()
  }

  #begin(task: Task): void {
    const cancel = new AbortController()
    const ended = this.#run(task, cancel.signal)
      .catch((err: unknown) => {
        if (this.#closed) return
        if (cancel.signal.aborted) this.#store.record(task.id, this.#endOf(task.id))
        else this.#store.record(task.id, { state: 'failed', reason: err instanceof Error ? err.message : String(err) })
      })
      .then(
        () => {
          this.#active.delete(task.id)
          if (this.#opts.reruns) this.#opts.reruns.onEnded()
          else this.wake()
        },
        // Only a broken database gets here. The task keeps its last saved state, and the backup check tries again.
        (err: unknown) => {
          this.#active.delete(task.id)
          console.error(`task ${task.id}:`, err)
        },
      )
    this.#active.set(task.id, { cancel, ended, end: CANCELLED })
  }

  #endOf(id: number): TaskChange {
    return this.#active.get(id)?.end ?? CANCELLED
  }

  async #run(started: Task, signal: AbortSignal): Promise<void> {
    const { id } = started
    const taskDir = path.join(this.#opts.home, 'tasks', String(id))
    const worktree = path.join(taskDir, 'worktree')
    if (started.state === 'queued') this.#store.record(id, { state: 'running' })

    let task = !this.#isNew(started) ? started : await this.#prepare(started, worktree, signal)
    const factory = this.#factoryOf(task)
    if (!factory?.workflow) throw new Error(`the saved copy of factory version ${task.factoryVersion} is gone or was changed`)

    await this.#prepareReading(task, taskDir, signal)
    if (this.#closed) return
    const looksAgain = task.pull !== undefined && asksForAnotherLook(this.#store.history(id))
    if (task.pull && looksAgain) {
      const { base, commit } = await this.#repositories.updateReview(task.repo, worktree, task.pull, signal)
      if (this.#closed) return
      if (commit !== lastCommit(this.#store.history(id), task)) {
        // It may need other packages now.
        rmSync(setUpFile(taskDir, worktree), { force: true })
        task = this.#store.record(id, { baseCommit: base, events: [{ type: 'pull_request.fetched', commit }] })
      }
    }
    const lastRead = this.#store.history(id).findLast(({ type }) => type === 'pull_request.fetched' || type === 'review.read')
    if (task.pull && !task.pull.isUpdate && (looksAgain || lastRead?.type !== 'review.read')) await this.#readEarlier(task, signal)
    if (this.#closed) return
    if (task.pull?.isUpdate && !testedIn(this.#store.history(id))) {
      const end = await this.#testUpdate(task, factory, task.pull, taskDir, signal)
      if (this.#closed) return
      if (end === 'cancelled') {
        this.#store.record(id, this.#endOf(id))
        return
      }
    }

    const { workflow, round } = factory
    const hasChecks = this.#hasChecks(task, factory)
    const before = this.#store.history(id)
    const open = openRound(before)
    if (open && !before.some((entry) => (entry.type === 'visit.started' || entry.type === 'main.merged') && entry.position > open.position)) {
      // An earlier round that was dropped can have left something behind. With other files, it may need other packages.
      if (await this.#repositories.reset(task.repo, worktree, open.commit)) rmSync(setUpFile(taskDir, worktree), { force: true })
    }
    /** The visits that Kiln is looking after now, by name. More than one only in a parallel group. */
    const going = new Map<string, Promise<void>>()
    // Neither stops what runs next to it. The task ends once that is done.
    const errors: unknown[] = []
    let isCancelled = false
    for (;;) {
      if (this.#closed) return
      // A merge moves its base.
      task = this.#store.get(id) ?? task
      const history = this.#store.history(id)
      const steps = signal.aborted || isCancelled || errors.length > 0 ? [] : nextSteps(workflow, history, hasChecks, round)
      const { pause } = this.planLimits()
      const wanted = steps.filter(isWork).filter(({ visit }) => !going.has(visit))
      // Another agent would only run into the same limit. One that was already at work is followed to its end.
      const plan = planOf(task, this.#store.plans())
      const hold = pause ? pausedReason(pause) : plan && whyHeld(plan, this.#store)
      const fresh = hold ? wanted.filter(({ type }) => type === 'running') : wanted
      if (fresh.length > 0) {
        for (const [step, runId] of this.#saveStart(task, worktree, history, fresh)) {
          const visit = this.#visit(task, factory, step, runId, history, { taskDir, worktree }, signal)
            .then((end) => void (isCancelled ||= end === 'cancelled'), (err: unknown) => void errors.push(err))
            .finally(() => going.delete(step.visit))
          going.set(step.visit, visit)
        }
      }
      const [step] = steps
      if ((step?.type === 'check' || step?.type === 'sync') && !going.has(step.visit)) {
        const checking = (step.type === 'check' ? this.#check(task, factory, step, history, taskDir, signal) : this.#sync(task, step, history, { taskDir, worktree }, signal))
          .then((end) => void (isCancelled ||= end === 'cancelled'), (err: unknown) => void errors.push(err))
          .finally(() => going.delete(step.visit))
        going.set(step.visit, checking)
      }
      if (going.size > 0) {
        await Promise.race(going.values())
        continue
      }
      if (signal.aborted || isCancelled) {
        this.#store.record(id, this.#endOf(id))
        return
      }
      if (errors.length > 0) throw errors[0]
      if (hold && wanted.length > 0) {
        this.#store.record(id, { state: 'queued', reason: hold })
        return
      }
      if (task.rerun && this.#decideItself(task, steps)) continue
      await this.#settle(task, workflow, history, steps, signal)
      return
    }
  }

  /** Answers what a rerun would ask you, because nobody waits for it. False when it asks nothing now. */
  #decideItself({ id, rerun }: Task, steps: NextStep[]): boolean {
    const [next] = steps
    if (steps.some(({ type }) => type === 'failed')) return false
    const by = KILN
    if (next?.type === 'waiting') {
      const { approval, opened } = next
      this.#store.record(id, { events: [...(opened ? [] : [{ type: 'approval.opened' as const, ...approval }]), { type: 'approval.answered', visit: approval.visit, answer: 'approve', by }] })
      return true
    }
    if (next?.type === 'asking') {
      this.#store.record(id, { events: [{ type: 'question.answered', visit: next.visit, answer: DECIDE_YOURSELF, by }] })
      return true
    }
    if (next?.type === 'unready') {
      const { visit, missing, opened } = next
      this.#store.record(id, { events: [...(opened ? [] : [{ type: 'ticket.unready' as const, visit, missing }]), { type: 'ticket.accepted', visit, by, note: rerun?.accepted?.note }] })
      return true
    }
    return false
  }

  /** Saves that these visits start, before their runs exist, so a crash right here can't lose or repeat one. */
  #saveStart(task: Task, worktree: string, history: HistoryEntry[], steps: WorkStep[]): [WorkStep, string][] {
    const named = steps.map((step): [WorkStep, string] => [step, step.type === 'running' ? step.runId : createRunId()])
    const events = named.flatMap(([{ type, visit, retryOf, corrects, sentBack }, runId]): TaskEvent[] =>
      type === 'start' ? [{ type: 'visit.started', visit, runId, because: retryOf || corrects ? undefined : sentBack?.reason, versions: toolVersions() }] : [],
    )
    if (steps.some(({ type, aside }) => type === 'start' && !aside)) this.#codeOf(task).restore(task.repo, worktree)
    if (events.length > 0) this.#store.record(task.id, { events })
    return named
  }

  /** Nothing is left for an agent to do now. Ends the task, or has it wait for you. */
  async #settle(task: Task, workflow: Group, history: HistoryEntry[], steps: NextStep[], signal: AbortSignal): Promise<void> {
    const { id } = task
    const failed = steps.flatMap((step) => (step.type === 'failed' ? [step.reason] : []))
    if (failed.length > 0) {
      this.#store.record(id, { state: 'failed', reason: failed.join('\n') })
      return
    }
    // In a parallel group, one thing after the other.
    const [next] = steps
    switch (next?.type) {
      case 'done': {
        if (openRound(history)) return this.#finishRound(task, history, signal)
        const test = task.pull?.isUpdate && testedIn(history)
        const verdict = test && verdictOf(workflow, history)
        if (verdict) {
          this.#store.record(id, { events: [{ type: 'update.judged', verdict }], state: 'waiting', reason: VERDICT_LABELS[verdict.verdict] })
          return
        }
        if (test) {
          this.#store.record(id, { state: 'done', ...sumUp(test) })
          return
        }
        if (task.pull) {
          this.#store.record(id, { state: 'done', outcome: next.outcome ?? 'Reviewed', reason: whatCameOf(task.pull, history) })
          return
        }
        if (next.pullRequest === false) {
          this.#store.record(id, { state: 'done', outcome: next.outcome, reason: 'It ends without a pull request, as the factory says for this kind of work.' })
          return
        }
        if (task.rerun) {
          const hasChanged = lastCommit(history, task) !== task.baseCommit
          this.#store.record(id, { state: 'done', reason: hasChanged ? 'It ended with a change for you to look at. Nothing of it is on GitHub.' : 'It ended without changing a file.' })
          return
        }
        const change = await this.#publish(task, workflow, history, signal)
        if (!this.#closed) this.#store.record(id, { state: change.pullRequest ? 'in_review' : 'done', ...change })
        return
      }
      case 'waiting': {
        const { approval, opened } = next
        this.#store.record(id, { events: opened ? [] : [{ type: 'approval.opened', ...approval }], state: 'waiting', reason: approval.question })
        return
      }
      case 'unready': {
        const { visit, missing, opened } = next
        const more = missing.length > 1 ? ` (and ${missing.length - 1} more)` : ''
        this.#store.record(id, {
          events: opened ? [] : [{ type: 'ticket.unready', visit, missing }],
          state: 'waiting',
          reason: `The ticket isn't ready: ${missing[0]}${more}`,
        })
        return
      }
      case 'asking':
        this.#store.record(id, { state: 'waiting', reason: next.question })
        return
      case 'stuck':
        // Nobody helps a rerun, so this is how it ended.
        this.#store.record(id, { state: task.rerun ? 'failed' : 'stuck', reason: next.reason })
    }
  }

  /** Runs one visit to its end and saves what came of it. Changes nothing about the task's state. */
  async #visit(task: Task, factory: Factory, step: WorkStep, runId: string, history: HistoryEntry[], { taskDir, worktree: shared }: { taskDir: string; worktree: string }, signal: AbortSignal): Promise<'cancelled' | undefined> {
    const { id, repo } = task
    const { visit, stage, aside, sentBack, retryOf, corrects, recheckOf, answered, wasPaused, note } = step
    const worker = factory.workers.find(({ name }) => name === stage.worker)
    if (!worker) throw new Error(`there is no worker "${stage.worker}"`)

    // One for all tries at this stage in one visit to its group. Nothing is committed in the meantime.
    const worktree = aside ? path.join(taskDir, 'copies', visit.replace(/#\d+$/, '').replaceAll('/', '.')) : shared
    if (aside) await this.#codeOf(task).createCopy(repo, worktree, lastCommit(history, task) ?? 'HEAD', signal)
    if (this.#closed) return undefined

    if (stage.keepsBehavior && !history.some(({ type }) => type === 'behavior.checked')) {
      const failed = await this.#checkBefore(task, factory, visit, taskDir, signal)
      if (this.#closed) return undefined
      if (failed === 'cancelled') return failed
      if (failed) {
        this.#store.record(id, { events: [{ type: 'visit.failed', visit, reason: failed }] })
        return undefined
      }
    }

    let repeated: RepeatedCheck[] | undefined
    if (stage.repeatChecks !== undefined) {
      const ran = await this.#repeatChecks(task, factory, visit, stage.repeatChecks, taskDir, signal)
      if (this.#closed || ran === undefined) return undefined
      if (ran === 'cancelled') return ran
      repeated = ran
      // Then there is nothing for an agent to find out.
      if (!ran.some(endedDifferently) && stage.artifacts.every(({ name }) => name === stage.suggests)) {
        this.#store.record(id, { events: [{ type: 'visit.finished', visit, output: { [stage.suggests!]: { any: false, items: [] } }, suggests: stage.suggests }] })
        return undefined
      }
    }
    const known = stage.suggests === undefined ? [] : this.#store.knownSuggestions(repo, placeOf(visit))

    let looked = lookedAt(history, visit)
    if (stage.vulnerability !== undefined && !looked) {
      // What is open there now says nothing about then.
      const found = task.rerun ? { pulls: [] } : await findBotPulls(this.#github, repo, signal)
      if (this.#closed) return undefined
      if (signal.aborted) return 'cancelled'
      this.#store.record(id, { events: [{ type: 'vulnerability.looked', visit, output: stage.vulnerability, ...found }] })
      looked = lookedAt(this.#store.history(id), visit)
    }

    // Whoever only chooses a route reads, so nothing has to be installed.
    const repository = repositoryIn(factory, repo)
    const told = stage.decides ? undefined : repository
    const setUp = setUpFile(taskDir, worktree)
    const mayAsk = questionsIn(sinceAsked(history)).filter((asked) => placeOf(asked.visit) === placeOf(visit)).length < stage.maxQuestions
    const readable = readableIn(history, taskDir)
    const session = sessionFile({ cwd: worktree, runId, runsDir: path.join(taskDir, 'runs') })
    this.#sessions.add(session)
    let result = await runVisit({
      visit,
      stage,
      round: roundOf(stage.name, visit, history),
      mayAsk,
      runId,
      prompt: stagePrompt(task, worker, stage, history, { sentBack, retryOf, corrects, recheckOf, answered, wasPaused, note }, mayAsk, aside, told, factory.comments, task.rerun ? task.rerun.releases : releasesFor(planOf(task, this.#store.plans()), task.dedupeKey, this.#store), readable, factory.automations.find(({ name, schedule }) => name === task.automation && !schedule)?.prompt, looked, { known, repeated }),
      model: worker.model,
      worktree,
      readDirs: readable.map(({ dir }) => dir),
      taskDir,
      adapter: this.#opts.adapter ?? 'claude-code',
      sandbox: sandboxFor(repository, this.#opts.sandbox),
      hidesGitHub: task.rerun !== undefined,
      setup: existsSync(setUp) ? [] : told?.setup,
      commandsHere: this.#opts.commandsHere,
      command: this.#opts.command,
      factoryDir: this.#library.folder(factory.version),
      signal,
    }).finally(() => this.#sessions.delete(session))
    if (result.isSetUp) {
      mkdirSync(path.dirname(setUp), { recursive: true })
      writeFileSync(setUp, '')
    }
    if (this.#closed) return undefined
    if (result.status !== 'cancelled' && result.limits && (result.agent || result.status === 'paused')) this.#learnLimits(result.limits, result.status)

    let commit: string | undefined
    let files: StageFile[] = []
    if (result.status === 'finished') {
      try {
        // Before anything is moved or committed, so that the agent can go on from its own files.
        const wrong = await falseClaims(stage, result.output, {
          ticket: issuesOf(task, history).map(({ title, text }) => `${title}\n${text}`).join('\n\n'),
          worktree,
          // Compared with the commit before this visit, so it is the same after a stop during the commit.
          changed: () => this.#codeOf(task).changes(repo, worktree, lastCommit(history, task) ?? 'HEAD'),
          inChange: task.pull && task.baseCommit ? () => this.#codeOf(task).linesShown(repo, task.baseCommit!, lastCommit(history, task)!) : undefined,
          earlier: earlierReview(history)?.comments.map(({ id: comment }) => comment),
          handedOver: () => handedOver(worktree, filesDir(taskDir, runId)),
          misplaced: () => this.#codeOf(task).misplaced(repo, worktree),
          history,
        })
        if (!aside) wrong.push(...leftConflicts(worktree, history))
        if (stage.verdict !== undefined) wrong.push(...wrongVerdict(stage.verdict, readVerdict(result.output[stage.verdict]), testedIn(history)))
        if (stage.vulnerability !== undefined) wrong.push(...wrongAssessment(stage.vulnerability, result.output[stage.vulnerability] as Assessment, looked?.pulls ?? []))
        if (stage.perIssue !== undefined) wrong.push(...wrongDecisions(stage.perIssue, result.output[stage.perIssue] as Decisions, issuesOf(task, history).map(({ name }) => name)))
        if (stage.suggests !== undefined) wrong.push(...wrongSuggestions(stage.suggests, result.output[stage.suggests] as Suggestions, known, repeated))
        if (stage.keepsBehavior) {
          const base = task.baseCommit ?? 'HEAD'
          wrong.push(...(await unfairChanges(await this.#codeOf(task).changes(repo, worktree, base), worktree, (name) => this.#codeOf(task).fileAt(repo, base, name))))
        }
        const open = openRound(history)
        if (open && factory.comments && factory.comments.answers.output in result.output) {
          const last = lastCommit(history, task) ?? 'HEAD'
          const hasChanged = last !== open.commit || (await this.#codeOf(task).changes(repo, worktree, last)).length > 0
          wrong.push(...wrongAnswers(factory.comments, result.output, open.comments ?? [], hasChanged))
        }
        if (this.#closed) return undefined
        if (wrong.length > 0) {
          const { output, usage, agent } = result
          const reason = wrong.join('\n')
          if ((corrects?.tries ?? 0) < MAX_CORRECTIONS) {
            this.#store.record(id, { events: [{ type: 'visit.refused', visit, reason, output, usage, agent }] })
            return undefined
          }
          throw new Error(`its answer still isn't true. ${reason}`)
        }
        files = collectFiles(worktree, filesDir(taskDir, runId), (text) => this.#store.clean(text))
        // Done again after a stop right here, it finds nothing left to commit.
        if (task.pull && !aside) await this.#codeOf(task).reset(repo, worktree, lastCommit(history, task)!)
        else if (!aside) commit = await this.#codeOf(task).commit(repo, worktree, commitMessage(stage, task, history))
      } catch (err) {
        result = { status: 'failed', usage: result.usage, agent: result.agent, reason: `${stage.name}: ${err instanceof Error ? err.message : String(err)}` }
      }
      if (this.#closed) return undefined
    }
    // It may have failed because the sandbox did, so look before the next task starts.
    if (result.status === 'failed' && this.#opts.adapter !== 'mock') this.#setup = undefined

    if (result.status === 'cancelled') return 'cancelled'
    if (result.status === 'failed') {
      const { reason, usage, agent } = result
      this.#store.record(id, { events: [{ type: 'visit.failed', visit, reason, usage, agent }] })
    } else if (result.status === 'paused') {
      const { pause, usage, agent } = result
      this.#store.record(id, { events: [{ type: 'visit.paused', visit, ...pause, usage, agent }] })
    } else if (result.status === 'asked') {
      // What it changed so far stays in the worktree, and is committed when the stage is done.
      const { question, options, usage, agent } = result
      this.#store.record(id, { events: [{ type: 'question.asked', visit, question, options, usage, agent }] })
    } else {
      const { output, usage, agent } = result
      const changed = commit !== lastCommit(history, task) ? commit : undefined
      const testChanges = changed && task.baseCommit ? await this.#codeOf(task).testChanges(repo, task.baseCommit, changed, this.#commandsFor(task)) : undefined
      if (this.#closed) return undefined
      this.#store.record(id, { events: [{ type: 'visit.finished', visit, output, usage, agent, commit: changed, files: files.length > 0 ? files : undefined, testChanges, decides: stage.perIssue, suggests: stage.suggests }] })
      if (aside) rmSync(worktree, { recursive: true, force: true })
    }
    return undefined
  }

  /** Brings the task up to date with the main branch, now that you approved it. */
  async #sync(task: Task, { visit }: SyncStep, history: HistoryEntry[], { taskDir, worktree }: { taskDir: string; worktree: string }, signal: AbortSignal): Promise<'cancelled' | undefined> {
    const { id, repo, baseCommit } = task
    const ours = lastCommit(history, task)
    if (!baseCommit || !ours) throw new Error('the commit that this task started from is unknown')
    const merged = await this.#codeOf(task).mergeMain(repo, worktree, baseCommit, ours, signal).catch((err: unknown) => {
      if (signal.aborted) return 'cancelled' as const
      throw new Error(`Kiln couldn't look whether the main branch moved: ${err instanceof Error ? err.message : String(err)}`)
    })
    if (this.#closed) return undefined
    if (merged === 'cancelled') return merged
    if (!merged) {
      this.#store.record(id, { events: [{ type: 'main.unchanged', visit }] })
      return undefined
    }
    // It may need other packages now.
    rmSync(setUpFile(taskDir, worktree), { force: true })
    const { commit, base, branch, conflicts } = merged
    this.#store.record(id, { baseCommit: base, events: [{ type: 'main.merged', visit, commit, base, branch, conflicts: conflicts.length > 0 ? conflicts : undefined }] })
    return undefined
  }

  /** Goes on from what someone else pushed to the task's branch. */
  async #catchUp(task: Task, pull: number, signal: AbortSignal): Promise<TaskChange | undefined> {
    const ours = lastCommit(this.#store.history(task.id), task)
    if (!ours) return undefined
    const taskDir = path.join(this.#opts.home, 'tasks', String(task.id))
    const worktree = path.join(taskDir, 'worktree')
    const taken = await this.#repositories.takeOver(task.repo, worktree, pull, ours, signal)
    if (!taken) return undefined
    // It may need other packages now.
    rmSync(setUpFile(taskDir, worktree), { force: true })
    const { base, ...pushed } = taken
    return { baseCommit: base, events: [{ type: 'pull_request.pushed', ...pushed }] }
  }

  /** Runs the repository's own commands on a fresh copy of what the visit left, and saves how they went. */
  async #check(task: Task, factory: Factory, step: CheckStep, history: HistoryEntry[], taskDir: string, signal: AbortSignal): Promise<'cancelled' | undefined> {
    const { id, repo } = task
    const { visit, runId = createRunId() } = step
    if (!step.runId) this.#store.record(id, { events: [{ type: 'checks.started', visit, runId }] })
    const { setup, checks = [], ...repository } = repositoryIn(factory, repo) ?? { owner: '', name: '' }
    const folder = path.join(taskDir, 'copies', `checks.${runId}`)
    const oldFolder = `${folder}-old`
    const clear = () => [folder, oldFolder].forEach((each) => rmSync(each, { recursive: true, force: true }))
    let end: TaskEvent
    try {
      await this.#codeOf(task).createCopy(repo, folder, lastCommit(history, task) ?? 'HEAD', signal)
      if (this.#closed) return undefined
      const options = {
        runId,
        visit,
        setup,
        checks,
        folder,
        taskDir,
        adapter: this.#opts.adapter ?? 'claude-code',
        sandbox: this.#opts.adapter === 'mock' ? undefined : sandboxFor(repository, this.#opts.sandbox),
        command: this.#opts.command,
        signal,
      }
      const show = (onOldCode?: true): ChecksOptions['onCheck'] => (check) => {
        if (!this.#closed) this.#store.setCurrentCheck(id, { visit, ...check, onOldCode })
      }
      const results = await runChecks({ ...options, onCheck: show() })
      if (this.#closed) return undefined
      const havePassed = results !== 'cancelled' && results.every(({ exitCode }) => exitCode === 0)
      const newTests = havePassed ? await this.#tryNewTests(task, history, { ...options, folder: oldFolder, onCheck: show(true) }, { folder, onCheck: show() }, step.runId !== undefined) : undefined
      if (results === 'cancelled' || newTests === 'cancelled') {
        clear()
        return 'cancelled'
      }
      end = { type: 'checks.finished', visit, results, newTests }
    } catch (err) {
      if (signal.aborted) return 'cancelled'
      // They were cut off while Kiln was away. Nothing is lost by starting over.
      if (step.runId && !this.#closed) {
        clear()
        return this.#check(task, factory, { type: 'check', visit }, history, taskDir, signal)
      }
      // The sandbox may be the reason, so look before the next task starts.
      if (this.#opts.adapter !== 'mock') this.#setup = undefined
      end = { type: 'checks.failed', visit, reason: err instanceof Error ? err.message : String(err) }
    } finally {
      if (!this.#closed) this.#store.setCurrentCheck(id, undefined)
    }
    if (this.#closed) return undefined
    this.#store.record(id, { events: [end] })
    clear()
    return undefined
  }

  /** Whether the checks pass on the code that the task started from. Gives the reason when they don't, because then nobody could tell what a change broke. */
  async #checkBefore(task: Task, factory: Factory, visit: string, taskDir: string, signal: AbortSignal): Promise<string | undefined> {
    const results = await this.#checksOnBase(task, factory, visit, taskDir, signal, 1, 'so nothing can show that the change keeps the behavior')
    if (!Array.isArray(results)) return results
    const failed = results.filter(({ exitCode }) => exitCode !== 0)
    if (failed.length > 0) return `The checks already fail without any change, so nothing could show that a change keeps the behavior: ${failed.map(({ command }) => command).join(', ')}. Get them to pass on the main branch first`
    this.#store.record(task.id, { events: [{ type: 'behavior.checked', results }] })
    return undefined
  }

  /** Runs the checks several times on the same code, once for each time that the task is at this stage. Undefined when that failed or Kiln stops. */
  async #repeatChecks(task: Task, factory: Factory, visit: string, times: number, taskDir: string, signal: AbortSignal): Promise<RepeatedCheck[] | 'cancelled' | undefined> {
    const before = this.#store.history(task.id).findLast((entry) => entry.type === 'checks.repeated' && placeOf(entry.visit) === placeOf(visit))
    if (before?.type === 'checks.repeated') return repeatedChecks(before.results)
    const results = await this.#checksOnBase(task, factory, visit, taskDir, signal, times, 'so there is nothing to run several times')
    if (this.#closed) return undefined
    if (results === undefined) return []
    if (results === 'cancelled') return results
    const setup = Array.isArray(results) && results.find(({ isSetup }) => isSetup)
    if (typeof results === 'string' || setup) {
      this.#store.record(task.id, { events: [{ type: 'visit.failed', visit, reason: typeof results === 'string' ? results : `The repository's setup failed, so no check was run: ${results[0]!.command}` }] })
      return undefined
    }
    this.#store.record(task.id, { events: [{ type: 'checks.repeated', visit, results }] })
    return repeatedChecks(results)
  }

  /** What the checks say about the code that the task started from. A text says why they couldn't be run. Undefined when Kiln stops, or none are run with the mock agent. */
  async #checksOnBase(task: Task, factory: Factory, visit: string, taskDir: string, signal: AbortSignal, times: number, without: string): Promise<CheckResult[] | string | undefined> {
    const { id, repo, baseCommit = 'HEAD' } = task
    const { setup, checks, ...repository } = repositoryIn(factory, repo) ?? { owner: '', name: '' }
    if (!checks?.length) return `${repo} has no checks in factory.yaml, ${without}. Add them under x-kiln.checks`
    if (this.#opts.adapter === 'mock' && !this.#opts.commandsHere) return undefined
    const runId = createRunId()
    const folder = path.join(taskDir, 'copies', `before.${runId}`)
    try {
      await this.#codeOf(task).createCopy(repo, folder, baseCommit, signal)
      if (this.#closed) return undefined
      const results = await runChecks({
        runId, visit, setup, checks: Array.from({ length: times }, () => checks).flat(), folder, taskDir, signal,
        adapter: this.#opts.adapter ?? 'claude-code',
        sandbox: this.#opts.adapter === 'mock' ? undefined : sandboxFor(repository, this.#opts.sandbox),
        command: this.#opts.command,
        onCheck: (check) => { if (!this.#closed) this.#store.setCurrentCheck(id, { visit, ...check }) },
      })
      return this.#closed ? undefined : results
    } catch (err) {
      if (signal.aborted) return 'cancelled'
      return `The checks couldn't be run on the code as it is: ${err instanceof Error ? err.message : String(err)}`
    } finally {
      if (!this.#closed) {
        this.#store.setCurrentCheck(id, undefined)
        rmSync(folder, { recursive: true, force: true })
      }
    }
  }

  /** Runs the repository's checks on a dependency update and, when some fail, on the code without it. All of it in the sandbox,
   * because installing the new version can run its scripts. */
  async #testUpdate(task: Task, factory: Factory, pull: ReviewedPull, taskDir: string, signal: AbortSignal, startsOver = false): Promise<'cancelled' | undefined> {
    const { id, repo } = task
    const { setup, checks, ...repository } = repositoryIn(factory, repo) ?? { owner: '', name: '' }
    if (!checks?.length) throw new Error(`${repo} has no checks in factory.yaml, so there is nothing to test the update with`)
    if (this.#opts.adapter === 'mock' && !this.#opts.commandsHere) throw new Error("the mock agent has no sandbox, and a repository's checks never run outside one")
    const history = sinceAsked(this.#store.history(id))
    // Trying again starts over.
    const last = history.findLast(({ type }) => type === 'update.testing' || type === 'retried')
    const resumed = !startsOver && last?.type === 'update.testing' ? last : undefined
    let started = resumed
    if (!started) {
      const commit = lastCommit(history, task)!
      const codes = await this.#repositories.withAndWithout(repo, pull, commit, signal)
      if (this.#closed) return undefined
      const event = { type: 'update.testing', runId: createRunId(), commit, ...codes } as const
      this.#store.record(id, { events: [event] })
      started = { ...event, taskId: id, at: '', position: 0 }
    }
    const { runId, commit, main, tested, hasConflicts } = started
    const folders = { with: path.join(taskDir, 'copies', `update.${runId}`), without: path.join(taskDir, 'copies', `update.${runId}-without`) }
    const clear = () => Object.values(folders).forEach((each) => rmSync(each, { recursive: true, force: true }))
    const run = async (update: 'with' | 'without', code: string, these: string[]) => {
      await this.#repositories.createCopy(repo, folders[update], code, signal)
      if (this.#closed) return 'cancelled'
      return runChecks({
        runId,
        visit: 'update',
        setup,
        checks: these,
        folder: folders[update],
        taskDir: path.join(taskDir, `${update}-update`),
        adapter: this.#opts.adapter ?? 'claude-code',
        sandbox: this.#opts.adapter === 'mock' ? undefined : sandboxFor(repository, this.#opts.sandbox),
        command: this.#opts.command,
        signal,
        onCheck: (check) => {
          if (!this.#closed) this.#store.setCurrentCheck(id, { visit: 'update', ...check, update })
        },
      })
    }
    try {
      const withUpdate = await run('with', tested, checks)
      if (this.#closed) return undefined
      // A check can need what an earlier one made, such as a build. What comes after the last failure says nothing new.
      const failed = withUpdate === 'cancelled' ? -1 : withUpdate.findLastIndex(({ exitCode }) => exitCode !== 0)
      const without = withUpdate !== 'cancelled' && failed !== -1 ? await run('without', main, withUpdate[failed]!.isSetup ? [] : checks.slice(0, failed + 1)) : undefined
      if (this.#closed) return undefined
      clear()
      if (withUpdate === 'cancelled' || without === 'cancelled') return 'cancelled'
      this.#store.record(id, { events: [{ type: 'update.tested', test: { commit, main, hasConflicts, withUpdate, without } }] })
      return undefined
    } catch (err) {
      if (this.#closed) return undefined
      clear()
      if (signal.aborted) return 'cancelled'
      // They were cut off while Kiln was away. Nothing is lost by starting over.
      if (resumed) return this.#testUpdate(task, factory, pull, taskDir, signal, true)
      // The sandbox may be the reason, so look before the next task starts.
      if (this.#opts.adapter !== 'mock') this.#setup = undefined
      throw err
    } finally {
      if (!this.#closed) this.#store.setCurrentCheck(id, undefined)
    }
  }

  /** Runs the tests on the old code, now that they pass on the new one. Not being able to is no reason to stop the task. */
  async #tryNewTests(task: Task, history: HistoryEntry[], options: ChecksOptions, newCode: Pick<ChecksOptions, 'folder' | 'onCheck'>, isResumed: boolean): Promise<NewTests | 'cancelled' | undefined> {
    const { repo, baseCommit } = task
    const { checks, setup, folder, taskDir, runId, signal } = options
    const commit = lastCommit(history, { baseCommit })
    if (!baseCommit || !commit || commit === baseCommit) return undefined
    try {
      const old = await this.#codeOf(task).oldCode(repo, baseCommit, commit)
      if (!old || 'result' in old) return old
      const last = checks.findLastIndex(runsTests)
      if (last === -1) return { result: 'unknown', reason: "None of the repository's checks looks like it runs tests." }
      // The tests may need what an earlier check made, such as a build.
      const whole = checks.slice(0, last + 1)
      const onOldCode = async (name: string, these: string[]) => {
        const dir = path.join(taskDir, name)
        const isStarted = existsSync(runDirFor({ cwd: folder, runId, runsDir: path.join(dir, 'runs') }))
        if (!isStarted) await this.#codeOf(task).createOldCopy(repo, folder, commit, baseCommit, old, signal)
        return this.#closed ? undefined : runChecks({ ...options, checks: these, taskDir: dir })
      }
      const few = await this.#fewerTests(task, commit, old, whole, { ...options, ...newCode })
      if (few === 'cancelled' || this.#closed) return few === 'cancelled' ? few : undefined
      if (few) {
        const results = await onOldCode('old-code', few)
        if (!results || results === 'cancelled') return results
        const newTests = judge(results, setup)
        // The whole run could still fail in a test that the task didn't touch.
        if (newTests.result !== 'unproven' || !old.keepsOthers) return newTests
      }
      const results = await onOldCode(few ? 'old-code-whole' : 'old-code', whole)
      return !results || results === 'cancelled' ? results : judge(results, setup)
    } catch (err) {
      if (signal.aborted) return 'cancelled'
      // Cut off while Kiln was away, so all of it starts over.
      if (isResumed) throw err
      return { result: 'unknown', reason: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * The same checks with only the new and changed tests in them. They run on the new code first, where they have to pass.
   * Otherwise a failure on the old code could come from how Kiln named the files. One that doesn't pass stays whole.
   * Undefined when this leaves nothing out.
   */
  async #fewerTests(task: Task, commit: string, { tests }: OldCode, whole: string[], options: ChecksOptions): Promise<string[] | 'cancelled' | undefined> {
    const narrowed = await this.#codeOf(task).narrow(task.repo, commit, whole.filter(runsTests), tests)
    const isUseful = () => narrowed.some((each) => each && each.files.length > 0)
    if (!isUseful()) return undefined
    // This copy is set up already.
    const tried = await runChecks({ ...options, setup: undefined, checks: narrowed.flatMap((each) => (each ? [each.command] : [])), taskDir: path.join(options.taskDir, 'few-tests') })
    if (tried === 'cancelled') return tried
    const passed = new Set(tried.flatMap(({ command, exitCode }) => (exitCode === 0 ? [command] : [])))
    narrowed.forEach((each, index) => {
      if (each && !passed.has(each.command)) narrowed[index] = undefined
    })
    if (!isUseful()) return undefined
    return whole.map((check) => (runsTests(check) ? (narrowed.shift()?.command ?? check) : check))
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

  /** Pushes what a round changed. When it changed nothing, the checks would only fail again, so that comes to you. */
  async #finishRound(task: Task, history: HistoryEntry[], signal: AbortSignal): Promise<void> {
    const { id, repo } = task
    const open = openRound(history)!
    const { round, commit: from } = open
    const commit = lastCommit(history, task) ?? from
    const settings = this.#factoryOf(task)?.comments
    const drafted = settings && open.comments ? answersOf(settings, history, round) : undefined
    const approved = roundAsked(history)
    if (open.needsApproval && !(approved?.type === 'round.answered' && approved.answer === 'approve')) {
      this.#store.record(id, { events: [{ type: 'round.asked', round, commit, answers: drafted ?? [] }], state: 'waiting', reason: ROUND_QUESTION })
      return
    }
    // What you left out stays with you.
    const given = approved?.type === 'round.answered' ? (approved.answers ?? []) : drafted
    if (open.update && commit === from) {
      this.#store.record(id, { events: [{ type: 'round.finished', round, commit, result: 'unchanged' }], state: 'in_review', reason: NOTHING_TO_MERGE })
      return
    }
    if (commit === from) {
      const failed = ownFailures(pullRequestChecks(history, open.position))
      const unanswered = open.needsApproval ? 0 : (open.comments?.length ?? 0) - (given?.length ?? 0)
      const events: TaskEvent[] = [{ type: 'round.finished', round, commit, result: 'unchanged', answers: given }]
      const left = whatIsLeft(failed, unanswered, ' still')
      // Every comment was declined, and Kiln says why on GitHub.
      if (given && left === '') {
        this.#store.record(id, { events, state: 'in_review' })
        void this.#follower.look()
      } else this.#store.record(id, { events, state: 'stuck', reason: `Round ${round} on the pull request changed nothing${left && `, so ${left}`}` })
      return
    }
    const result = await pushRound(this.#github, this.#repositories, { repo, pull: pullNumber(task), from, commit }, signal)
    const isPushed = result === 'pushed'
    // Without what came from the main branch.
    const merged = open.update && history.findLast((entry) => entry.type === 'main.merged')
    const since = merged && merged.type === 'main.merged' ? merged.commit : from
    const hasWork = isPushed && since !== commit
    const testChanges = hasWork ? await this.#repositories.testChanges(repo, since, commit, this.#commandsFor(task)) : undefined
    const size = hasWork ? sizeOf(await this.#repositories.filesBetween(repo, since, commit)) : undefined
    if (this.#closed) return
    // Someone else's commit counts. The next look at the pull request goes on from there.
    this.#store.record(id, { ...(open.update && !isPushed && { baseCommit: open.base }), events: [{ type: 'round.finished', round, commit: isPushed ? commit : from, result, size, testChanges, answers: isPushed ? given : undefined }], state: 'in_review' })
    // The replies name this commit, so they go out right after it.
    if (isPushed && given?.length) void this.#follower.look()
  }

  /** Kiln's copy of the code. A rerun has its own, or its agents could find what was merged, and what other reruns did. */
  #codeOf({ id, repo, rerun }: Task): Repositories {
    if (!rerun) return this.#repositories
    let code = this.#rerunCode.get(id)
    if (!code) {
      const repos = [repo, ...(rerun.readable ?? []).map((other) => other.repo)]
      code = new Repositories(path.join(this.#opts.home, 'tasks', String(id), 'repos'), Object.fromEntries(repos.map((name) => [name, this.#originOf({ id }, name)])))
      this.#rerunCode.set(id, code)
    }
    return code
  }

  /** Stands in for GitHub. */
  #originOf({ id }: Pick<Task, 'id'>, repo: string): string {
    return path.join(this.#opts.home, 'tasks', String(id), 'origins', `${repo}.git`)
  }

  /** What the repository names to set it up and check it. */
  #commandsFor(task: Task): string[] {
    const { setup = [], checks = [] } = repositoryIn(this.#factoryOf(task), task.repo) ?? {}
    return [...setup, ...checks]
  }

  /** Gives the task its own copy of the other repositories of its plan, as they are when it begins. Later stages see the same. */
  async #prepareReading(task: Task, taskDir: string, signal: AbortSignal): Promise<void> {
    const history = this.#store.history(task.id)
    const known = new Map(readableIn(history, taskDir).map((each) => [each.repo, each]))
    for (const { repo, dir, commit } of known.values()) if (!existsSync(dir)) await this.#codeOf(task).createCopy(repo, dir, commit, signal)
    const plan = planOf(task, this.#store.plans())
    for (const repo of task.rerun ? (task.rerun.readable ?? []).map((other) => other.repo) : plan ? reposOf(plan) : []) {
      if (repo === task.repo || known.has(repo)) continue
      // Blockers can have been merged a moment ago.
      const commit = await this.#codeOf(task).createReading(repo, readingDir(taskDir, repo), signal, 0)
      if (this.#closed) return
      this.#store.record(task.id, { events: [{ type: 'repo.readable', repo, commit }] })
    }
  }

  /** Each time that Kiln gets the code, because others can have answered since. */
  async #readEarlier(task: Task, signal: AbortSignal): Promise<void> {
    const history = this.#store.history(task.id)
    const now = lastCommit(history, task)!
    const earlier = await readEarlier(this.#github, task, history, (commit) => this.#repositories.leadsTo(task.repo, commit, now), signal)
    if (!this.#closed) this.#store.record(task.id, { events: [{ type: 'review.read', earlier }] })
  }

  async #prepare(task: Task, worktree: string, signal: AbortSignal): Promise<Task> {
    if (task.rerun) {
      const { start, readable = [], factory } = task.rerun
      for (const { repo, commit } of [{ repo: task.repo, commit: start }, ...readable]) await this.#opts.reruns!.copyCode(repo, commit, this.#originOf(task, repo), signal)
      const { branch, base } = await this.#codeOf(task).createWorktree(task.repo, task.id, worktree, signal)
      return this.#store.record(task.id, { factoryVersion: factory.version, branch, baseCommit: base })
    }
    // The first look starts to fetch what is new.
    this.#library.refresh(this.#opts.factoryDir)
    await this.#imports.settled()
    const factory = this.factoryFor(task.repo, task.automation)
    if (task.pull) {
      // Without a branch of its own on the task, nothing could ever be pushed for it.
      const isThere = task.factoryVersion !== undefined && existsSync(worktree)
      const { base, commit } = isThere ? await this.#repositories.updateReview(task.repo, worktree, task.pull, signal) : await this.#repositories.createReview(task.repo, task.id, worktree, task.pull, signal)
      if (isThere) rmSync(setUpFile(path.dirname(worktree), worktree), { force: true })
      return this.#store.record(task.id, { factoryVersion: factory.version, baseCommit: base, events: [{ type: 'pull_request.fetched', commit }] })
    }
    const { branch, base } = await this.#codeOf(task).createWorktree(task.repo, task.id, worktree, signal)
    return this.#store.record(task.id, { factoryVersion: factory.version, branch, baseCommit: base })
  }
}

/** You sent the review back, and no agent has started on it again. The newest code is what counts then. */
function asksForAnotherLook(history: HistoryEntry[]): boolean {
  const last = history.findLast((entry) => entry.type === 'approval.answered' || entry.type === 'visit.started' || entry.type === 'review.asked')
  return last?.type === 'approval.answered' && last.answer === 'revise'
}

/** Everyone can read it once it is pushed, and the title of a vulnerability report can say how to attack. */
function commitMessage({ displayName, name }: WorkStage, { title }: Task, history: HistoryEntry[]): string {
  return history.some(({ type }) => type === 'vulnerability.looked') ? (displayName ?? name) : `${displayName ?? name}: ${title}`
}

/** What Kiln found on GitHub for this visit, or for an earlier try at the same. */
function lookedAt(history: HistoryEntry[], visit: string) {
  const found = history.findLast((entry) => entry.type === 'vulnerability.looked' && entry.visit === visit)
  return found?.type === 'vulnerability.looked' ? found : undefined
}

/** What the stages that ran left as their verdict on the update. The last one counts. */
function verdictOf(workflow: Group, history: HistoryEntry[]): UpdateVerdict | undefined {
  const outputs = new Map(workStages(workflow).flatMap(({ name, verdict }) => (verdict === undefined ? [] : [[name, verdict] as const])))
  return sinceAsked(history)
    .flatMap((entry) => {
      const name = entry.type === 'visit.finished' ? outputs.get(placeOf(entry.visit).split('/').at(-1)!) : undefined
      // Checked when the visit ended.
      return entry.type === 'visit.finished' && name !== undefined ? [readVerdict(entry.output[name]) as UpdateVerdict] : []
    })
    .at(-1)
}

const workStages = ({ stages }: Group): WorkStage[] => stages.flatMap((stage) => (stage.kind === 'work' ? [stage] : stage.kind === 'group' ? workStages(stage.group) : []))

/** Says that a worktree is set up. Kept outside of it, where no agent can reach it. */
const setUpFile = (taskDir: string, worktree: string) => path.join(taskDir, 'setup', path.relative(taskDir, worktree).replaceAll(path.sep, '.'))

const readingDir = (taskDir: string, repo: string) => path.join(taskDir, 'reading', repo)

/** The other repositories that agents of this task can read, and where. */
const readableIn = (history: HistoryEntry[], taskDir: string) =>
  history.flatMap((entry) => (entry.type === 'repo.readable' ? [{ repo: entry.repo, commit: entry.commit, dir: readingDir(taskDir, entry.repo) }] : []))

const filesDir = (taskDir: string, runId: string) => path.join(taskDir, 'files', runId)

const sizeOf = (files: ChangedFile[]): ChangeSize => ({
  files: files.length,
  added: files.reduce((sum, file) => sum + file.added, 0),
  removed: files.reduce((sum, file) => sum + file.removed, 0),
})

/** The visit that an approval is about. */
const aboutOf = (approval: string) => approval.slice(0, approval.lastIndexOf('/'))

const isOpened = (history: HistoryEntry[], approval: string) =>
  sinceAsked(history).some((entry) => entry.type === 'approval.opened' && entry.visit === approval)

function whatCameOf({ number }: ReviewedPull, history: HistoryEntry[]): string {
  const posted = postedIn(history)
  if (!posted) return `Kiln read pull request #${number}, and posted nothing.`
  const count = posted.comments.length
  return `Kiln posted your review of pull request #${number}, with ${count === 0 ? 'no comments on lines' : count === 1 ? '1 comment' : `${count} comments`}.`
}

const repositoryIn = (factory: Factory | undefined, repo: string) => factory?.repositories.find(({ owner, name }) => `${owner}/${name}` === repo)

const repositoryNames = (factory: Factory) => factory.repositories.map(({ owner, name }) => `${owner}/${name}`)

function summarizeStages({ workflow }: Factory): StageSummary[] {
  if (!workflow) return []
  return summarizeGroup(workflow)
}

function summarizeGroup(group: Group): StageSummary[] {
  const order = stagesInOrder(group)
  return order.flatMap((stage, index) => {
    if (stage.kind === 'shared') return []
    const { name, displayName, gates } = stage
    const onward = stage.to.map(({ to }) => to).filter((to) => to === 'end' || order.findIndex((other) => other.name === to) > index)
    const next = group.parallel ? undefined : [...new Set(onward)]
    const approvals = gates.map((gate) => ({ name: gate.name, question: gate.prompt, review: gate.review, post: gate.post }))
    if (stage.kind === 'work') return [{ name, displayName, worker: stage.worker, approvals, next }]
    return [{ name, displayName, worker: stage.group.worker, approvals, next, stages: summarizeGroup(stage.group), parallel: stage.group.parallel || undefined }]
  })
}

/** How often the task has been at this stage, with this visit, over all visits to the groups around it. */
function roundOf(stage: string, visit: string, history: HistoryEntry[]): number {
  const isHere = (name: string) => name.split('/').at(-1)?.split('#')[0] === stage
  return history.filter((entry) => entry.type === 'visit.started' && entry.visit !== visit && isHere(entry.visit)).length + 1
}
