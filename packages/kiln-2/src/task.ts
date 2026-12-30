// What the server and the page both know about tasks. Nothing here may need Node.js.

import type { Rerun } from './past-tasks.js'
import type { PickedSuggestions } from './suggested.js'
import type { Turn } from './open-pull-request.js'
import type { PostSources } from './posted-review.js'
import type { ReviewSources } from './review.js'
import type { UpdateTest, UpdateVerdict } from './update.js'
import type { BotPull } from './vulnerability.js'

export type TaskState =
  | 'queued'
  /** It hasn't started, because it waits for other work. */
  | 'blocked'
  | 'running'
  /** An approval or a question is open, or the ticket isn't ready. */
  | 'waiting'
  /** Kiln cannot go on without help, for example at a visit cap. */
  | 'stuck'
  /** Something went wrong. It can be tried again. */
  | 'failed'
  /** Its pull request is open. Kiln follows it until it is merged or closed. */
  | 'in_review'
  | 'done'
  | 'rejected'
  | 'cancelled'

const FINAL_STATES: ReadonlySet<TaskState> = new Set(['done', 'rejected', 'cancelled'])
export const isFinal = (state: TaskState): boolean => FINAL_STATES.has(state)
/** It can't go on until you say how. */
export const needsHelp = (state: TaskState): boolean => state === 'stuck' || state === 'failed'
/** It has a record of what it took. A failed one loses it when you have it tried again. */
export const hasEnded = (state: TaskState): boolean => isFinal(state) || state === 'failed'
/** It waits for you, with a question or because it needs help. */
export const needsYou = (state: TaskState): boolean => state === 'waiting' || needsHelp(state)

/** A pull request that Kiln didn't open. It only reads it. */
export interface ReviewedPull {
  number: number
  /** Who opened it, by the name on GitHub. */
  author: string
  /** The branch that it is to be merged into. */
  into: string
  /** The team that was asked, when nobody asked you by name. */
  team?: string
  /** You handed it over by its link. */
  byHand?: true
  /** A bot opened it to update a dependency, so Kiln tests it. */
  isUpdate?: true
}

/** An issue that a task handles beside its own, because one change fixes both. */
export interface OtherIssue {
  /** Like `dedupeKey`. */
  key: string
  title: string
  text: string
  url?: string
}

export interface NewTask {
  /** Where it came from: `manual`, or the name of a source such as `github`. */
  source: string
  /** Names the item within every source, such as `github:owner/repo#12`. Adding the
   * same key again gives the existing task. */
  dedupeKey: string
  repo: string
  title: string
  text: string
  /** Where it came from, to look at it there. */
  url?: string
  workflow: string
  /** The automation that found it. It says where in the blueprint the task begins. */
  automation?: string
  /** The pull request that it is about, when Kiln reads somebody's change and makes none itself. */
  pull?: ReviewedPull
  /** The bot that wrote its text, by its name on GitHub. So the text is a report to check, and orders nothing. */
  reportedBy?: string
  /** More issues of the same kind, which one pull request handles too. `title` is then about all of them. */
  others?: OtherIssue[]
  /** What the first issue is called, when there are `others`. */
  firstTitle?: string
  /** It repeats a finished task. Only reruns have this, and they have a database of their own. */
  rerun?: Rerun
  /** The keys of what this one waits for, written like `dedupeKey`. Kiln may have no task for some. */
  blockedBy?: string[]
}

export interface Task extends NewTask {
  blockedBy: string[]
  id: number
  state: TaskState
  /** Why it is in this state, when there is something to say. */
  reason?: string
  createdAt: string
  updatedAt: string
  /** The factory version it runs on from start to end. Set when it starts. */
  factoryVersion?: string
  /** Its git branch, and the commit that branch started from. */
  branch?: string
  baseCommit?: string
  /** The address of the pull request that Kiln opened for it. */
  pullRequest?: string
  /** What it ended with, when the factory has a name for that and there is no pull request. */
  outcome?: string
  /** Position of its latest history entry. */
  position: number
}

/** A comment on one line of a pull request, as the file is after the change. */
export interface ReviewComment {
  file: string
  line: number
  text: string
  /** Such as `Bug`. Only for you. */
  kind?: string
}

/** The review that Kiln posted on GitHub, as you left it. */
export interface PostedReview {
  id: number
  url: string
  commit: string
  opening: string
  comments: ReviewComment[]
}

/** A comment that you made on a line of somebody else's pull request before, with what others said to it. */
export interface EarlierComment {
  /** GitHub's own number. */
  id: number
  file: string
  line?: number
  text: string
  url: string
  /** Its line is gone, so `line` is where it was. */
  isOutdated?: true
  isResolved?: true
  replies: { by: string; text: string }[]
}

/** What you said about a pull request before the review that is going on. */
export interface EarlierReview {
  /** The code that was reviewed last. Missing when it never was. */
  commit?: string
  /** That commit is no longer part of the pull request. */
  isRewritten?: true
  comments: EarlierComment[]
  /** What you said about it as a whole. */
  notes: string[]
}

/** What happened to a pull request after Kiln read it. */
export interface PullNews {
  /** The newest one now. */
  commit: string
  /** How many are new. Missing when what was there was rewritten. */
  commits?: number
  ended?: 'merged' | 'closed'
}

/** What a visit cost. `usd` is missing when the agent reported none. */
export interface Usage {
  tokens: number
  usd?: number
}

/** What a pull request took, saved when it is merged or closed. */
export interface PullRequestOutcome {
  rounds: number
  /** Of the whole task. */
  usage: Usage
  /** How long agents worked, added up. */
  workMs: number
  /** From when Kiln opened it. */
  openMs: number
  /** From when the task was added. */
  totalMs: number
}

/** How often you had to do something for a task. Merging its pull request doesn't count. */
export interface SteppedIn {
  /** Answers that the factory asks for each time, such as to an approval. Sending work back is counted below. */
  approvals: number
  /** An agent asked you something, or the ticket wasn't ready. */
  questions: number
  /** You had it tried again, gave it more rounds, or took over its pull request. */
  help: number
  sentBack: number
}

/** How merged work was undone later: somebody reverted it, or most of its lines are gone. */
export type Undone = { how: 'reverted'; commit: string; by: string; at: string } | { how: 'rewritten' }

/** What became of a merged change afterwards. */
export interface Afterwards {
  undone?: Undone
  /** You said that Kiln's work wasn't the reason. */
  isExcused?: true
  /** The time in which it counts is over. */
  isFinal?: true
}

/** What a task took, saved when it ends. */
export interface TaskRecord {
  /** `done`: it ended without a pull request, as it should. `closed`: its pull request was, without a merge. */
  result: 'merged' | 'closed' | 'done' | 'rejected' | 'cancelled' | 'failed'
  endedAt: string
  usage: Usage
  /** How many visits have a cost that nobody knows, for example because they were stopped. `usage` is without those. */
  unknownCosts: number
  /** How long agents worked, added up. */
  workMs: number
  /** Without the time between the end of a review and its next start. */
  totalMs: number
  /** How much of that it waited for you, also to merge its pull request. */
  yourMs: number
  steppedIn: SteppedIn
  /** How often a stage had to do its work again, for whatever reason. */
  wentBack: number
  /** On its pull request. */
  rounds: number
  /** More than one of a kind when it changed on the way. */
  ranWith: { models: string[]; claudeCode: string[]; kiln: string[] }
  /** Missing until Kiln has something to say about it. */
  afterwards?: Afterwards
}

/** Something that a task waits for. */
export interface WaitsFor {
  /** Such as `owner/repo#12`, or a file's name. */
  name: string
  /** Missing when Kiln doesn't do the work. */
  task?: Pick<Task, 'id' | 'title' | 'state'>
  /** That it is merged isn't enough. */
  needsRelease?: true
}

/** A task's key without its source and without the mark that tells files with the same name apart. */
export const keyLabel = (key: string): string => (key.startsWith('markdown:') ? key.slice(9).replace(/#\w+$/, '') : key.replace(/^[^:]+:/, ''))

/** The tools that a visit was started with. */
export interface ToolVersions {
  kiln: string
  yak: string
}

/** What really ran in a visit, as Claude Code itself says. Nothing here for the mock agent. */
export interface AgentInfo {
  /** More than one when it changed on the way. */
  models?: string[]
  claudeCode?: string
  /** The agents that it started itself, and the models used besides its own. */
  helpers?: { count: number; models: string[] }
}

/** Something a stage handed over, such as a screenshot. */
export interface StageFile {
  /** Its path in the folder that the stage filled, such as `checkout/after.png`. */
  name: string
  size: number
}

/** How one of the repository's own commands went. */
export interface CheckResult {
  command: string
  exitCode: number
  /** The end of what it printed. */
  output: string
  /** It is the repository's setup, which failed, so no check could run. */
  isSetup?: true
}

/** The command that Kiln runs now while it checks a task. Never saved, because yak's own files have it after a restart. */
export interface CurrentCheck {
  /** The visit or the approval whose work is checked. */
  visit: string
  command: string
  /** Its place in the list, from 1, and how long the list is. Missing for the repository's setup, which comes before it. */
  place?: { number: number; of: number }
  startedAt: string
  /** It runs on the code from before the task, where the new tests should fail. */
  onOldCode?: true
  /** It tests a dependency update, on the code with it or without it. */
  update?: 'with' | 'without'
}

/** The name a rule reads it by, such as `newTests.result == 'unproven'`. */
export const NEW_TESTS = 'newTests'
/** `unproven`: they pass either way. `none`: there is code but no new test. `only_tests`: there is no code to try them without. */
export const NEW_TESTS_RESULTS = ['proven', 'unproven', 'none', 'only_tests', 'unknown'] as const

/** Whether the tests that a task added or changed fail without its code, as they should. */
export interface NewTests {
  result: (typeof NEW_TESTS_RESULTS)[number]
  /** How the tests went on the old code. */
  results?: CheckResult[]
  /** Why it is unknown. */
  reason?: string
}

export interface ChangedFile {
  name: string
  /** Its old name, when it was renamed. */
  before?: string
  status: 'added' | 'changed' | 'deleted' | 'renamed'
  added: number
  removed: number
  /** It isn't text, so there are no lines to show. */
  isBinary?: true
  isTest: boolean
}

/** How much a change is, in files and lines. */
export interface ChangeSize {
  files: number
  added: number
  removed: number
}

export interface FileDiff {
  text: string
  /** It was too long to give all of it. */
  isCut?: true
}

/** How closely to look at a change. Only a label. */
export interface Risk {
  level: 'low' | 'medium' | 'high'
  reasons: string[]
}

/** What a task changed so far. */
export interface TaskChanges {
  files: ChangedFile[]
  risk: Risk
}

/** One thing that an agent said or did. */
export interface AgentLine {
  text: string
  /** It said this. Anything else is something it did. */
  isSaid?: true
  /** `text` is a command that it ran. */
  isCommand?: true
  /** The end of what the command printed, or the error. */
  output?: string
  hasFailed?: true
  /** An agent that it started itself said or did this. */
  isHelper?: true
}

/** What the agent of one visit did so far. */
export interface VisitActivity {
  /** `setup`: the repository's own setup runs first. `starting`: the agent hasn't said anything yet. */
  phase: 'setup' | 'starting' | 'working'
  /** Oldest first. */
  lines: AgentLine[]
  /** How many older lines are left out. */
  left: number
  /** When the agent last gave a sign of life. */
  lastAt?: string
}

/** What is new on the main branch since the task last had it. */
export interface MainNews {
  /** The main branch's name. */
  branch: string
  /** 0 when nothing is new. */
  commits: number
  /** The files that would conflict. */
  conflicts: string[]
}

/** A line in a test file. Without `line`, it is about the whole file. */
export interface TestLine {
  file: string
  line?: number
  text?: string
}

/** What a task did to the tests that were there, and to what decides how they run. It can all be fair. */
export interface TestChanges {
  /** Tests and expectations that are gone or read differently now, by their old line. */
  removed: TestLine[]
  /** Tests that don't run any more, by their new line. */
  skipped: TestLine[]
  /** Such as the test script and the CI files. */
  checkFiles: string[]
  /** There were too many lines to keep them all. */
  isCut?: true
  /** Why Kiln couldn't look. */
  problem?: string
}

/** How one of GitHub's checks on a pull request ended. */
export interface PullRequestCheck {
  name: string
  result: 'passed' | 'failed' | 'skipped'
  url?: string
  /** The end of what a failed one printed. Anyone who can change what runs there can have written it. */
  log?: string
  /** Why Kiln doesn't know what a failed one found. */
  problem?: string
  /** It fails on the main branch too, so this change isn't the reason. */
  alsoOnMain?: true
}

/** What a round has to say to one comment. */
export interface CommentAnswer {
  comment: number
  /** Otherwise `reply` says why nothing was changed for it. */
  fixed: boolean
  reply: string
}

/** A limit of your Claude plan. */
export type PlanLimit = '5-hour' | 'weekly' | 'weekly Opus' | 'weekly Sonnet'

/** How full one of them is, as Claude Code reported it last. */
export interface PlanWindow {
  limit: PlanLimit
  /** From 0 to 1. */
  used: number
  resetsAt: string
}

/** No agent starts until then, because a limit was hit. */
export interface PlanPause {
  /** Missing when Claude Code didn't say which. */
  limit?: PlanLimit
  until: string
}

/** Empty with an API key, which has no such limits. */
export interface PlanLimits {
  windows: PlanWindow[]
  pause?: PlanPause
}

/** Whether a task that already started waits for a limit of your Claude plan. Nothing else gives a queued task a reason. */
export const isPaused = ({ state, reason }: Pick<Task, 'state' | 'reason'>): boolean => state === 'queued' && reason !== undefined

/** How following a pull request is going. */
export interface FollowInfo {
  /** Missing until Kiln has looked for the first time since it started. */
  lookedAt?: string
  /** Why the last look didn't work, or not fully. */
  problem?: string
  /** GitHub's checks on `commit` at that look. The history only gets them once all have ended. */
  checks?: { commit: string; all: RunningCheck[] }
}

/** How far GitHub's checks on a pull request are. Skipped ones don't count. */
export interface CheckCounts {
  passed: number
  failed: number
  running: number
}

/** Without `result`, it is still running. */
export type RunningCheck = Pick<PullRequestCheck, 'name' | 'url'> & Partial<Pick<PullRequestCheck, 'result'>>

/** `revise` sends the work back. */
export type Answer = 'approve' | 'revise' | 'reject'
export const ANSWERED: Record<Answer, string> = { approve: 'approved', revise: 'sent back', reject: 'rejected' }

/** Something that happened to a task. `visit` names one visit to a stage,
 * such as `delivery#1/implement#2`: the second Implement in the first
 * Delivery. An approval adds its own name to the visit it is about, such as
 * `plan#1/plan_ok`. Each of these can happen once per visit. */
export type TaskEvent =
  /** `commit` holds what the visit changed, when it changed something. `because` says why the work came back, when it did. */
  | { type: 'visit.started'; visit: string; runId: string; because?: string; versions?: ToolVersions }
  /** From here on, agents of this task can read this other repository of its plan, as it was at this commit. */
  | { type: 'repo.readable'; repo: string; commit: string }
  | { type: 'visit.finished'; visit: string; output: Record<string, unknown>; usage?: Usage; agent?: AgentInfo; commit?: string; files?: StageFile[]; testChanges?: TestChanges
      /** The name of the output that has a decision about each issue. */
      decides?: string
      /** The name of the output with a list for you to tick. */
      suggests?: string }
  /** It ended with an answer that isn't true. The stage goes on from there, with the reason. */
  | { type: 'visit.refused'; visit: string; reason: string; output: Record<string, unknown>; usage?: Usage; agent?: AgentInfo }
  | { type: 'visit.failed'; visit: string; reason: string; usage?: Usage; agent?: AgentInfo }
  /** It ran into a limit of your Claude plan. The same stage goes on after the reset, from what is in the folder. */
  | ({ type: 'visit.paused'; visit: string; usage?: Usage; agent?: AgentInfo } & PlanPause)
  /** The visit ended with this question instead of a result. The stage goes on once you answer. */
  | { type: 'question.asked'; visit: string; question: string; options: string[]; usage?: Usage; agent?: AgentInfo }
  | { type: 'question.answered'; visit: string; answer: string; by: string }
  /** The visit found that work on the ticket can't start. */
  | { type: 'ticket.unready'; visit: string; missing: string[] }
  /** The ticket was changed where it came from, so the stage checks it again. */
  | { type: 'ticket.changed'; visit: string }
  /** You sent the ticket on without a change. */
  | { type: 'ticket.accepted'; visit: string; by: string; note?: string }
  /** `about` is the visit whose output is to be judged. */
  | { type: 'approval.opened'; visit: string; about: string; question: string }
  /** `posted` is the review that went out with it, and `dropped` the comments that you left out. */
  | { type: 'approval.answered'; visit: string; answer: Answer; by: string; note?: string; posted?: PostedReview; dropped?: ReviewComment[]; suggested?: PickedSuggestions }
  /** Kiln runs the repository's own check commands on what the visit changed. */
  | { type: 'checks.started'; visit: string; runId: string }
  | { type: 'checks.finished'; visit: string; results: CheckResult[]; newTests?: NewTests }
  /** They couldn't be run, which says nothing about the work. */
  | { type: 'checks.failed'; visit: string; reason: string }
  /** You approved, and nothing new was on the main branch since the task last had it. `visit` is the approval. */
  | { type: 'main.unchanged'; visit: string }
  /** You approved, and Kiln merged what was new on the main branch. `commit` is the task's newest since, and `base` the main
   * branch's. The files under `conflicts` need work, and were committed as git left them. */
  | { type: 'main.merged'; visit: string; commit: string; base: string; branch: string; conflicts?: string[] }
  /** You had a visit done again. Without `visit`, the task failed outside of any. */
  | { type: 'retried'; visit?: string; by: string; note?: string }
  /** The visit's route was at its limit, and you raised it. Without `visit`, it is the limit on rounds on the pull request. */
  | { type: 'rounds.added'; visit?: string; rounds: number; by: string; note?: string }
  /** Not a draft where GitHub doesn't offer them. */
  | { type: 'pull_request.opened'; url: string; draft: boolean }
  /** Someone else changed the pull request's branch, and Kiln goes on from there. `commits` is missing when they rewrote
   * what was there. */
  | { type: 'pull_request.pushed'; commit: string; commits?: number; by: string[] }
  /** Kiln got the code of the pull request that the task is about, as it was then. */
  | { type: 'pull_request.fetched'; commit: string }
  /** The task had ended, and the author asked for your review again, or you did by its link. Its stages start from the first one.
   * `isUpdate`: a dependency update has other commits now, or is open again. */
  | { type: 'review.asked'; byHand?: true; isUpdate?: true }
  /** Kiln runs the repository's checks on a dependency update. `commit` is the update's own, `main` the code without it, and
   * `tested` the two together. */
  | { type: 'update.testing'; runId: string; commit: string; main: string; tested: string; hasConflicts?: true }
  | { type: 'update.tested'; test: UpdateTest }
  /** The stages are done. It waits for you until its pull request is merged or closed, or you put it aside. */
  | { type: 'update.judged'; verdict: UpdateVerdict }
  | { type: 'update.put_aside'; by: string }
  /** The repository's checks passed on the code as it was, before a stage that has to keep its behavior. */
  | { type: 'behavior.checked'; results: CheckResult[] }
  /** The repository's checks ran several times on the same code, for a stage that looks for flaky tests. */
  | { type: 'checks.repeated'; visit: string; results: CheckResult[] }
  /** Before an agent finds out whether a vulnerability affects the repository, Kiln looked for pull requests of bots that may
   * fix it. `output` has the agent's answer once the visit is over. `problem` says why Kiln couldn't look. */
  | { type: 'vulnerability.looked'; visit: string; output: string; pulls: BotPull[]; problem?: string }
  /** Kiln read what you said about the pull request before. */
  | { type: 'review.read'; earlier: EarlierReview }
  /** What GitHub says about the pull request itself. `author` is who opened it there, which is you. `conflicts`: with the main
   * branch. `behind`: the repository wants the newest main branch in it before a merge, and who has to see to that. */
  | { type: 'pull_request.status'; draft: boolean; author?: string; conflicts?: true; behind?: 'kiln' | 'you' }
  /** All of GitHub's checks on this commit have ended. Empty when GitHub ran none for a while. */
  | { type: 'pull_request.checked'; commit: string; checks: PullRequestCheck[] }
  /** Kiln works on the open pull request again, from this commit on. Its visits have names such as `round#1/fix#1`. */
  | { type: 'round.started'; round: number; commit: string; /** What it answers. */ comments?: number[]; /** Nothing of it leaves Kiln until you agree, because it answers people. */ needsApproval?: true; /** It starts by merging the main branch, for this reason. Its stages only run when that needs work. */ update?: 'conflicts' | 'behind'; /** What the task had of the main branch before. */ base?: string }
  /** The round is ready, with these replies to people. Kiln waits until you have looked at them. */
  | { type: 'round.asked'; round: number; commit: string; answers: CommentAnswer[] }
  /** `answers` are the replies to post, as you left them. With `revise`, the round's stages start again with your note. */
  | { type: 'round.answered'; round: number; answer: 'approve' | 'revise'; by: string; note?: string; answers?: CommentAnswer[] }
  /** `commit` is what the pull request has now. `stopped`: someone else changed the pull request meanwhile, or you took it
   * over, so what the round did is dropped. `size` and `testChanges` are only about this round. */
  | { type: 'round.finished'; round: number; commit: string; result: 'pushed' | 'unchanged' | 'stopped'; size?: ChangeSize; testChanges?: TestChanges; answers?: CommentAnswer[] }
  /** Kiln replied to this comment on GitHub. It also marked a bot's thread as resolved, but never a person's. */
  | { type: 'pull_request.replied'; comment: number }
  /** Kiln asks whether the draft is ready for review, as it is with this commit. */
  | { type: 'pull_request.ready_asked'; commit: string }
  /** Without `isReady`, it stays a draft, and Kiln asks again once there is another commit. */
  | { type: 'pull_request.ready_answered'; commit: string; by: string; isReady: boolean }
  /** The threads on lines that are resolved on GitHub, each by its first comment. */
  | { type: 'pull_request.threads'; resolved: number[] }
  /** You work on the pull request yourself. Kiln only looks at it until you hand it back. */
  | { type: 'pull_request.taken_over'; by: string }
  | { type: 'pull_request.handed_back'; by: string }
  | { type: 'pull_request.reviewed'; id: number; by: string; isBot?: true; forKiln?: true; verdict: 'approved' | 'changes requested' | 'commented'; text: string; url: string }
  /** With `file`, it is about a line of the change. `replyTo` is the comment that it answers. */
  /** `forKiln`: from a bot that the factory has Kiln answer, or a person who may write to the repository. `byKiln`: its own reply, posted as you. */
  | { type: 'pull_request.commented'; id: number; by: string; isBot?: true; forKiln?: true; byKiln?: true; text: string; url: string; file?: string; line?: number; replyTo?: number }
  | { type: 'pull_request.merged'; by?: string; commit?: string; outcome?: PullRequestOutcome }
  /** Without a merge. */
  | { type: 'pull_request.closed'; outcome?: PullRequestOutcome }
  /** Some time after the merge. Without `undone`, the change is still there. `isFinal`: Kiln doesn't look again. */
  | { type: 'pull_request.looked_back'; undone?: Undone; isFinal?: true }
  /** Whether you say that Kiln's work wasn't the reason for undoing it. */
  | { type: 'undone.excused'; by: string; isExcused: boolean }

export type HistoryEvent = { type: 'added' } | { type: 'state'; from: TaskState; to: TaskState; reason?: string } | TaskEvent

export type HistoryEntry = HistoryEvent & {
  /** Rises with every entry, across all tasks. */
  position: number
  taskId: number
  at: string
}

/** A task as the task list shows it. */
export interface TaskSummary extends Omit<Task, 'text'> {
  /** The visit that started last. */
  visit?: string
  /** It hasn't started, and doesn't while you have its kind of work paused. */
  isHeld?: true
  /** Everything its visits have cost so far. */
  usage: Usage
  /** Who has to act next on its open pull request. */
  turn?: Turn
  /** Only while Kiln runs the repository's checks. */
  currentCheck?: CurrentCheck
  /** For a dependency update that waits for you to merge or close it. */
  verdict?: Pick<UpdateVerdict, 'verdict' | 'why'>
  /** Only while its pull request is open and GitHub's checks on the newest commit are known. */
  checkCounts?: CheckCounts
}

/** A stage of the task's workflow, whether it has run or not. */
export interface StageSummary {
  name: string
  displayName?: string
  worker: string
  /** With `review`, the approval is about finished work. With `post`, it is about a review to post on GitHub. */
  approvals: { name: string; question: string; review?: ReviewSources; post?: PostSources }[]
  /** The stages inside, when it is a group. Its worker leads them. */
  stages?: StageSummary[]
  /** The stages beside it that can come after it, or `end`. Routes that go back are left out. Missing when they run at the same time. */
  next?: string[]
  /** The stages inside run at the same time. */
  parallel?: true
}

/** What can be done for a stuck or failed task, besides ending it. */
export interface Help {
  /** The visit that went wrong. Missing when the task failed outside of any. */
  visit?: string
  canRetry: boolean
  /** False when the stages are done, and only the pull request is missing. */
  hasNextAgent: boolean
  /** Only when it is stuck at a limit, of a route or of its pull request. */
  canAddRounds: boolean
  /** It hasn't started yet, and trying again starts it without what it waits for. */
  startsAnyway?: true
  /** Its pull request is open, and trying again or adding rounds starts one on it. */
  startsRound?: true
}

/** The most rounds that can be added at once. */
export const MAX_ADDED_ROUNDS = 10

/** What came of adding a markdown file. */
export interface AddedFile {
  task: Task
  /** `asked again` when a finished review starts once more. `checked again` when its ticket wasn't ready and the file has changed since. */
  result: 'added' | 'checked again' | 'asked again' | 'already added'
}

export interface TaskDetails {
  task: Task
  history: HistoryEntry[]
  /** In the order they run. Empty until the task has started. */
  stages: StageSummary[]
  /** The stages of a round on the open pull request, when the factory has them. */
  round?: StageSummary
  /** Only once it has ended. */
  record?: TaskRecord
  /** Only while it is stuck or failed. */
  help?: Help
  /** Only until it starts. */
  waitsFor?: WaitsFor[]
  /** The tasks that its suggestions became, by their keys. */
  taskIds?: Record<string, number>
}

/** Something on this computer that keeps agents from starting. */
export interface SetupProblem {
  problem: string
  /** A command to run in a terminal. */
  fix?: string
}

/** What new tasks run on. */
export interface FactorySummary {
  name: string
  repositories: string[]
  stages: StageSummary[]
  /** Mistakes in the folder now. Kiln uses the last version without any. */
  problems: string[]
}

/** What a source is told about its task. Everything finer stays in Kiln. */
export const PROGRESS = ['started', 'needs you', 'in review', 'done'] as const
export type Progress = (typeof PROGRESS)[number]

/** How sending status back to a source is going. */
export interface StatusUpdatesInfo {
  /** The ones the source can show. */
  supported: readonly Progress[]
  /** How many tasks have a newer status than the source knows. */
  unsent: number
  /** Why nothing can be sent now. */
  down?: string
  /** What went wrong with single tasks. */
  problems: string[]
}

/** Something ready that Kiln didn't add. */
export interface SkippedItem {
  key: string
  title: string
  url?: string
  reason: string
  /** For a schedule: the time that it missed. */
  dueAt?: string
  /** The task that is about the same finding, or the last run of a schedule. */
  taskId?: number
}

/** How a source is doing, as of its last check. */
export interface SourceStatus {
  name: string
  /** Set when an automation of the factory looks here, and not `config.json`. */
  automation?: { name: string; enabled: boolean; stage?: string }
  /** When you paused it. Nothing new starts until you have it go on. */
  pausedAt?: string
  title: string
  /** What makes something ready, in words. */
  ready: string
  newTasksPerDay: number
  /** How many tasks it added in the last 24 hours. */
  addedToday: number
  /** When it may add the next one, once the limit is reached. */
  nextAt?: string
  /** Missing until its first check has ended. */
  checkedAt?: string
  /** Why the whole source can't be used now. The rest is then from the last check that worked. */
  down?: string
  /** When Kiln tries again, if that is later than usual. */
  retryAt?: string
  /** What went wrong with a part of it. */
  problems: string[]
  /** How many ready ones wait because the limit is reached, or it is paused. */
  held: number
  skipped: SkippedItem[]
  /** Set for a schedule, with when it starts next. */
  schedule?: { next?: string }
  /** Missing when Kiln sends no status back. */
  updates?: StatusUpdatesInfo
}

/** The source of work that starts at set times. */
export const SCHEDULE = 'schedule'

/** A visit without its counts, such as `delivery/build`. */
export const placeOf = (visit: string) => visit.replaceAll(/#\d+/g, '')

/** Names one kind of work: an automation, or without one all other work from a source. */
export const kindKey = (source: string, automation?: string) => `${source}/${automation ?? ''}`

/** `filesToChange` and `files_to_change` both read as `Files to change`. */
export function nameLabel(name: string): string {
  const words = name
    .replace(/([a-z\d])([A-Z])(?=[a-z])/g, (_, before: string, after: string) => `${before} ${after.toLowerCase()}`)
    .replace(/[_-]+/g, ' ')
    .trim()
  return words === '' ? name : words.charAt(0).toUpperCase() + words.slice(1)
}

/** What `timeout` ends with when it had to stop a command. */
export const TIMED_OUT = 124

/** Such as `failed with exit code 1`. */
export function checkLabel({ exitCode }: CheckResult): string {
  if (exitCode === 0) return 'passed'
  return exitCode === TIMED_OUT ? 'took too long and was stopped' : `failed with exit code ${exitCode}`
}

/** One or two sentences on what the new tests show. */
export function newTestsLabel({ result, reason }: NewTests): string {
  switch (result) {
    case 'proven':
      return 'They fail without this change and pass with it.'
    case 'unproven':
      return "They also pass without this change, so they don't show that it works."
    case 'none':
      return 'This change adds none.'
    case 'only_tests':
      return "This change has only tests and no code, so there is nothing to try them without."
    case 'unknown':
      return `Kiln couldn't try them without this change.${reason ? ` ${reason}` : ''}`
  }
}

/** How the newest change did in the repository's own checks. `results` is missing when Kiln ran none on it, which must
 * never look like a pass. Undefined when nothing has changed yet. */
export function checksOf(history: HistoryEntry[]): { results?: CheckResult[]; newTests?: NewTests } | undefined {
  const changed = history.findLastIndex((entry) => (entry.type === 'visit.finished' && entry.commit !== undefined) || entry.type === 'pull_request.pushed')
  if (changed === -1) return undefined
  const finished = history.slice(changed).findLast((entry) => entry.type === 'checks.finished')
  return finished?.type === 'checks.finished' ? { results: finished.results, newTests: finished.newTests } : {}
}

type RoundStarted = Extract<HistoryEntry, { type: 'round.started' }>

/** The round on the pull request that hasn't ended yet. */
export function openRound(history: HistoryEntry[]): RoundStarted | undefined {
  const last = history.findLast((entry) => entry.type === 'round.started' || entry.type === 'round.finished')
  return last?.type === 'round.started' ? last : undefined
}

/** The name of the visits in which the lead of a group chooses where the work goes next. No stage can have it. */
export const FOREMAN = 'foreman'
/** Whether it is such a visit. */
export const isDecision = (visit: string): boolean => new RegExp(`(^|/)${FOREMAN}#\\d+$`).test(visit)
/** The output of such a visit, with `to` and `reason`. */
export const NEXT_STAGE = 'next_stage'
/** Its `to` when no route clearly applies. */
export const NONE = 'none'

/** What happened since the author last asked for your review. All of it for any other task. */
export const sinceAsked = (history: HistoryEntry[]): HistoryEntry[] => history.slice(history.findLastIndex(({ type }) => type === 'review.asked') + 1)

/** The branch's newest commit, as far as the history goes. */
export const lastCommit = (history: HistoryEntry[], { baseCommit }: Pick<Task, 'baseCommit'>) =>
  history.reduce((last, entry) => ((entry.type === 'visit.finished' || entry.type === 'main.merged' || entry.type === 'pull_request.pushed' || entry.type === 'pull_request.fetched' || entry.type === 'round.finished') && entry.commit ? entry.commit : last), baseCommit)

/** What Kiln last found out about a change after its merge. */
export function undoneIn(history: HistoryEntry[]): Afterwards {
  const looked = history.findLast((entry) => entry.type === 'pull_request.looked_back')
  if (looked?.type !== 'pull_request.looked_back') return {}
  const { undone, isFinal } = looked
  const said = history.findLast((entry) => entry.type === 'undone.excused')
  const isExcused = undone !== undefined && said?.type === 'undone.excused' && said.isExcused
  return { ...(undone ? { undone } : {}), ...(isExcused ? { isExcused } : {}), ...(isFinal ? { isFinal } : {}) }
}

/** The task's reason while you have its pull request. */
export const TAKEN_OVER = 'You took over the pull request. Kiln leaves its branch and comments alone until you hand it back.'

/** Whether you work on the pull request yourself now. */
export function isTakenOver(history: HistoryEntry[]): boolean {
  return history.findLast(({ type }) => type === 'pull_request.taken_over' || type === 'pull_request.handed_back')?.type === 'pull_request.taken_over'
}

/** GitHub's checks that failed because of this change, as far as Kiln knows. */
export const ownFailures = (checks: PullRequestCheck[]): PullRequestCheck[] => checks.filter(({ result, alsoOnMain }) => result === 'failed' && !alsoOnMain)

/** How GitHub's checks went the last time that all had ended, before `position`. */
export function pullRequestChecks(history: HistoryEntry[], position = Infinity): PullRequestCheck[] {
  const last = history.findLast((entry) => entry.type === 'pull_request.checked' && entry.position < position)
  return last?.type === 'pull_request.checked' ? last.checks : []
}

/** What the whole task did to the tests, up to its newest change. Undefined when there is nothing to look at. */
export function testChangesOf(history: HistoryEntry[]): TestChanges | undefined {
  const newest = history.findLast((entry) => entry.type === 'visit.finished' && entry.commit !== undefined)
  return newest?.type === 'visit.finished' ? newest.testChanges : undefined
}
