import { type Answers, type GitHubApi, mayWrite, orNone, RefusedError } from '../github.js'
import { SourceDownError } from '../sources/source.js'
import { isFinal, isTakenOver, lastCommit, openRound, ownFailures, pullRequestChecks, type FollowInfo, type HistoryEntry, type PullRequestCheck, type Task, type TaskChange, type TaskEvent, type TaskStore } from '../store.js'
import { findChecks, lookIntoFailures, type FoundCheck } from './pull-request-checks.js'
import { canBeReady, commentsForKiln, isOnlyBehind, isReadyAsked, nextRound, READY_QUESTION, statusOf, threadsOf } from '../open-pull-request.js'
import type { AnsweredComments } from '../factory/types.js'
import { type GitHubThread, isAnswered, isOfKiln, readReplied, readThreads, sendReply } from './comments.js'
import { outcomeOf } from './blockers.js'
import { countRounds, haveComeBack, nextNumber } from './rounds.js'

const CHECK_EVERY_MS = 60_000
/** While little of GitHub's limit is left, so that opening pull requests still works. */
const CHECK_SELDOM_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60 * 1000
/** Times on GitHub are in whole seconds, so something newer can carry the same one. */
const SETTLED_MS = 5000
/** How long GitHub can still show the commit from before a push. */
const LAG_MS = 2 * 60_000
/** How long GitHub can take to start the checks of a new commit. Without any after that, it has none. */
const NO_CHECKS_MS = 5 * 60_000
/** How long people get to finish what they are writing, so that one round takes all of it. */
const QUIET_MS = 5 * 60_000

/** The parts of GitHub's answers that Kiln uses. */
interface User {
  login: string
  type: string
}
interface PullRequest {
  state: 'open' | 'closed'
  merged: boolean
  draft?: boolean
  user?: User | null
  merged_by: User | null
  merge_commit_sha: string | null
  updated_at: string
  head: { sha: string }
  base: { ref: string; repo?: { default_branch: string } }
  /** Null while GitHub is still finding out. */
  mergeable?: boolean | null
  mergeable_state?: string
}
interface Review {
  id: number
  user: User | null
  state: string
  body: string | null
  html_url: string
}
interface Comment {
  id: number
  user: User | null
  body: string | null
  html_url: string
}
interface LineComment extends Comment {
  path: string
  line: number | null
  original_line?: number | null
  in_reply_to_id?: number
}
export interface FollowerOptions {
  store: TaskStore
  github: GitHubApi
  /** Moves the task to what its pull request has now. Undefined when it is there already. */
  catchUp: (task: Task, pull: number, signal: AbortSignal) => Promise<TaskChange | undefined>
  /** How many rounds the task's factory allows. Undefined when it doesn't say what one goes through. */
  roundsFor: (task: Task) => { max: number; comments?: AnsweredComments } | undefined
  /** Ends this round and all that runs for it, and saves this change with it. */
  stopRound: (task: Task, round: number, change: TaskChange) => Promise<void>
  /** Called after a task was queued for a round. */
  onQueued: () => void
  checkEveryMs?: number
  quietMs?: number
}

/** What is known about one pull request while Kiln runs. Losing it costs a few requests, and nothing else. */
interface Known {
  answers: Answers
  /** Its last change that Kiln has read the reviews and comments for. */
  read?: string
  /** Checks that had all ended at the last look. More can still start. */
  ended?: string
  checks?: FollowInfo['checks']
  /** What didn't work in the last look, although the rest did. */
  trouble?: string
  info: FollowInfo
}

/**
 * Looks at every open pull request of a task, about once a minute. What it finds goes into the task's history,
 * and it only adds what isn't there yet. So a look can be cut off anywhere, and the next one adds the rest.
 * When checks failed, it starts a round, in which agents fix them.
 */
export class Follower {
  readonly #opts: FollowerOptions
  readonly #closed = new AbortController()
  readonly #known = new Map<number, Known>()
  #retryAt = 0
  #looking: Promise<void> | undefined
  #timer: NodeJS.Timeout | undefined

  constructor(opts: FollowerOptions) {
    this.#opts = opts
  }

  /** Looks now, then again and again. */
  start(): void {
    void this.#keepLooking()
  }

  close(): void {
    this.#closed.abort()
    clearTimeout(this.#timer)
  }

  info(id: number): FollowInfo {
    return this.#known.get(id)?.info ?? {}
  }

  /** Looks at every pull request once. Never throws. */
  look(): Promise<void> {
    this.#looking ??= this.#lookAtAll()
      .catch((err: unknown) => console.error('following pull requests:', err))
      .finally(() => (this.#looking = undefined))
    return this.#looking
  }

  async #keepLooking(): Promise<void> {
    await this.look()
    if (this.#closed.signal.aborted) return
    const usual = this.#opts.checkEveryMs ?? CHECK_EVERY_MS
    const wait = Math.max(this.#opts.github.isRunningLow ? CHECK_SELDOM_MS : usual, this.#retryAt - Date.now())
    // A longer wait would overflow the timer and run at once.
    this.#timer = setTimeout(() => void this.#keepLooking(), Math.min(wait, DAY_MS))
  }

  async #lookAtAll(): Promise<void> {
    const { signal } = this.#closed
    if (signal.aborted) return
    const { store } = this.#opts
    const inRounds = (['queued', 'running', 'waiting', 'stuck', 'failed'] as const).flatMap((state) => store.inState(state).filter((task) => task.pullRequest !== undefined))
    const tasks = [...store.inState('in_review'), ...inRounds]
    for (const id of this.#known.keys()) {
      if (tasks.some((task) => task.id === id)) continue
      this.#known.delete(id)
      store.setPullRequestChecks(id, undefined)
    }
    const lookedAt = ({ id }: Task) => this.info(id).lookedAt ?? ''
    // When GitHub's limit ends a round early, the next one starts with those that were left out.
    tasks.sort((a, b) => lookedAt(a).localeCompare(lookedAt(b)))

    for (const task of tasks) {
      const known: Known = this.#known.get(task.id) ?? { answers: new Map(), info: {} }
      this.#known.set(task.id, known)
      try {
        await this.#lookAt(task, known, signal)
        if (signal.aborted) return
        known.info = { lookedAt: new Date().toISOString(), problem: known.trouble, checks: known.checks }
      } catch (err) {
        if (signal.aborted) return
        const problem = err instanceof Error ? err.message : String(err)
        if (err instanceof SourceDownError) {
          this.#retryAt = err.retryAt?.getTime() ?? 0
          // It is the same for all of them.
          for (const { id } of tasks) {
            const other = this.#known.get(id) ?? { answers: new Map(), info: {} }
            this.#known.set(id, { ...other, info: { ...other.info, problem } })
          }
          return
        }
        known.info = { lookedAt: new Date().toISOString(), problem, checks: known.checks }
      }
    }
  }

  async #lookAt(task: Task, known: Known, signal: AbortSignal): Promise<void> {
    const { github, store, catchUp, stopRound, roundsFor, onQueued } = this.#opts
    const factory = roundsFor(task)
    const rounds: RoundRules | undefined = factory && {
      max: factory.max,
      quietMs: this.#opts.quietMs ?? QUIET_MS,
      base: () => store.get(task.id)?.baseCommit,
    }
    known.trouble = undefined
    const pull = pullNumber(task)
    const repo = `/repos/${task.repo}`
    const found = await orNone(github.ask<PullRequest>(`${repo}/pulls/${pull}`, signal, { known: known.answers }))
    if (!found) throw new Error(`GitHub doesn't show this pull request any more. Check that your GitHub token may still read ${task.repo}.`)

    // Any comment or review changes this time.
    if (found.updated_at !== known.read) {
      const isWhole = await this.#readTalk(task, pull, found.user?.login, known, signal, factory?.comments)
      if (isWhole && Date.now() - Date.parse(found.updated_at) > SETTLED_MS) known.read = found.updated_at
    }

    const head = found.head.sha
    /** Whatever a round did so far is dropped, because the pull request isn't what it started from any more. */
    const end = async (change: TaskChange) => {
      const open = openRound(store.history(task.id))
      if (!open) {
        this.#record(task, () => change, signal)
        return onQueued()
      }
      const stopped: TaskEvent = { type: 'round.finished', round: open.round, commit: open.commit, result: 'stopped' }
      await stopRound(task, open.round, { ...change, events: [stopped, ...(change.events ?? [])] })
      // Other tasks can wait for this one.
      onQueued()
    }
    const outcome = outcomeOf(store.history(task.id))
    if (found.merged) return end({ events: [{ type: 'pull_request.merged', by: found.merged_by?.login, commit: found.merge_commit_sha ?? undefined, outcome }], state: 'done' })
    if (found.state === 'closed') return end({ events: [{ type: 'pull_request.closed', outcome }], state: 'cancelled', reason: 'The pull request was closed without being merged.' })

    this.#record(task, (now) => ({ events: statusNews(now, found, lastCommit(now, store.get(task.id)!), rounds !== undefined) }), signal)
    await this.#answer(task, pull, known, signal)
    if (signal.aborted) return
    const history = store.history(task.id)
    const open = openRound(history)
    if (open) {
      if (head === open.commit || head === lastCommit(history, task)) return
      await end({ state: 'in_review' })
      if (signal.aborted) return
    } else if (isBeforePush(history, head)) return

    if (head !== lastCommit(store.history(task.id), task)) {
      const change = await catchUp(task, pull, signal)
      if (change) this.#record(task, (now) => (isTakenOver(now) ? change : { ...change, state: 'in_review' }), signal)
    }
    // GitHub starts no checks while there is a conflict, so there may be none to wait for.
    if (rounds) this.#record(task, (now) => (mayStart(store.get(task.id)!, now) && nextRound(now).update ? react(now, head, [], rounds) : {}), signal)
    if (store.get(task.id)?.state === 'queued') return onQueued()
    const checks = await this.#endedChecks(task, head, known, signal)
    if (!checks) return this.#askWhetherReady(task, known, false, signal)
    if (!isNews(store.history(task.id), head, checks)) {
      if (rounds) this.#record(task, (now) => (isTakenOver(now) ? {} : reactToComments(store.get(task.id)!, now, head, rounds)), signal)
      this.#askWhetherReady(task, known, true, signal)
      if (rounds) await this.#bringUpToDate(task, pull, rounds, signal)
      onQueued()
      return
    }
    const kept = rounds ? await lookIntoFailures(github, task.repo, checks, found.base.ref, signal) : checks.flatMap(({ name, result, url }) => (result ? [{ name, result, url }] : []))
    this.#record(task, (now) => {
      const { events = [], ...change } = rounds && !isTakenOver(now) ? react(now, head, kept, rounds) : {}
      return { ...change, events: [{ type: 'pull_request.checked', commit: head, checks: kept }, ...events] }
    }, signal)
    this.#askWhetherReady(task, known, true, signal)
    if (rounds) await this.#bringUpToDate(task, pull, rounds, signal)
    onQueued()
  }

  /** Merges the main branch when the repository asks for that and nothing else is left. Any earlier, reviews could be dismissed for nothing. */
  async #bringUpToDate({ id, repo }: Task, pull: number, rules: RoundRules, signal: AbortSignal): Promise<void> {
    const { github, store } = this.#opts
    const isDue = () => {
      const task = store.get(id)!
      const history = store.history(id)
      return task.state === 'in_review' && !isTakenOver(history) && isOnlyBehind(task, history)
    }
    if (signal.aborted || !isDue()) return
    const [owner, name] = repo.split('/')
    const answer = await github.askGraph<{ repository: { pullRequest: { reviewDecision: string | null } | null } | null }>(DECISION, { owner, name, pull }, signal)
    // Null where nobody has to review.
    const decision = answer.repository?.pullRequest?.reviewDecision ?? null
    if (signal.aborted || !isDue() || (decision !== null && decision !== 'APPROVED')) return
    this.#record(store.get(id)!, (now) => startUpdate(now, lastCommit(now, store.get(id)!)!, 'behind', rules), signal)
  }

  /** Asks you once a draft has nothing else left to do, and takes the question back when that changes or you did it on GitHub. */
  #askWhetherReady({ id }: Task, { checks }: Known, mayAsk: boolean, signal: AbortSignal): void {
    const { store } = this.#opts
    if (signal.aborted) return
    const task = store.get(id)!
    this.#record(task, (now) => {
      // One that was started again on GitHub.
      const isRunning = checks?.all.some(({ result }) => result === undefined)
      const can = !isRunning && canBeReady(task, now)
      if (isReadyAsked(task, now)) return can ? {} : { state: 'in_review' }
      const commit = lastCommit(now, task)
      const isDeclined = now.some((entry) => entry.type === 'pull_request.ready_answered' && !entry.isReady && entry.commit === commit)
      if (!can || !mayAsk || !commit || isDeclined || task.state !== 'in_review') return {}
      return { state: 'waiting', reason: READY_QUESTION, events: [{ type: 'pull_request.ready_asked', commit }] }
    }, signal)
  }

  /** Notes which threads are resolved, and sends the replies that are ready. When GitHub refuses, the rest still goes on. */
  async #answer(task: Task, pull: number, known: Known, signal: AbortSignal): Promise<void> {
    const { github, store } = this.#opts
    const history = store.history(task.id)
    const { replies } = commentsForKiln(history)
    if (replies.length === 0 && !threadsOf(history).some(({ file, state }) => file !== undefined && state !== 'resolved')) return
    try {
      const threads = await readThreads(github, task.repo, pull, signal)
      this.#record(task, (now) => threadNews(now, threads), signal)
      if (isTakenOver(history) || replies.length === 0) return
      const replied = await readReplied(github, task.repo, pull, replies, signal)
      for (const reply of replies) {
        if (signal.aborted) return
        await sendReply(github, task.repo, pull, reply, threads, replied)
        this.#record(task, (now) => ({ events: [{ type: 'pull_request.replied', comment: reply.comment }, ...(reply.toPerson ? [] : resolvedNow(now, reply.comment))] }), signal)
      }
    } catch (err) {
      if (signal.aborted || err instanceof SourceDownError) throw err
      known.trouble = err instanceof Error ? err.message : String(err)
    }
  }

  /** Saves what is new, unless the task has been ended meanwhile. */
  #record({ id }: Task, change: (history: HistoryEntry[]) => TaskChange, signal: AbortSignal): void {
    // The store may be closed by now.
    if (signal.aborted) return
    const { store } = this.#opts
    // Nothing here waits, so the task can't change in between.
    const task = store.get(id)
    if (!task || isFinal(task.state)) return
    const news = change(store.history(id))
    if (news.state !== undefined || news.events?.length) store.record(id, news)
  }

  /** Saves the reviews and comments that the history doesn't have yet, oldest first. False when some have to wait for a later look. */
  async #readTalk(task: Task, pull: number, author: string | undefined, known: Known, signal: AbortSignal, answered: AnsweredComments | undefined): Promise<boolean> {
    const { github, store } = this.#opts
    const { answers } = known
    const repo = `/repos/${task.repo}`
    // Reviews come first. The other way around, one could be saved before its comments on lines are.
    const reviews = await github.askAll<Review>(`${repo}/pulls/${pull}/reviews?sort=created`, signal, answers)
    const lineComments = await github.askAll<LineComment>(`${repo}/pulls/${pull}/comments?sort=created`, signal, answers)
    const comments = await github.askAll<Comment>(`${repo}/issues/${pull}/comments?sort=created`, signal, answers)
    const events: Talk[] = [
      ...reviews.flatMap((review): Talk[] => {
        const verdict = VERDICTS[review.state]
        const { by, isBot, text, url, id } = said(review)
        // Without words, its comments on lines say it all.
        if (!verdict || (verdict === 'commented' && text === '')) return []
        return [{ type: 'pull_request.reviewed', id, by, isBot, verdict, text, url }]
      }),
      ...lineComments.map((comment): Talk => {
        const line = comment.line ?? comment.original_line ?? undefined
        const forKiln = answered && isAnswered(answered, comment.user) ? (true as const) : undefined
        return { type: 'pull_request.commented', ...said(comment), forKiln, byKiln: byKiln(comment), file: comment.path, line, replyTo: comment.in_reply_to_id }
      }),
      ...comments.map((comment): Talk => ({ type: 'pull_request.commented', ...said(comment), byKiln: byKiln(comment) })),
    ]
    const has = new Set(store.history(task.id).flatMap((entry) => (entry.type === 'pull_request.reviewed' || entry.type === 'pull_request.commented' ? [keyOf(entry)] : [])))
    const news = events.filter((event) => !has.has(keyOf(event)))
    if (answered?.people) {
      const asks = news.filter((event) => !event.isBot && event.by !== author && !(event.type === 'pull_request.reviewed' && event.verdict === 'approved'))
      try {
        const trusted = new Map<string, boolean>()
        for (const { by } of asks) if (!trusted.has(by)) trusted.set(by, await mayWrite(github, task.repo, by, signal))
        for (const event of asks) if (trusted.get(event.by)) event.forKiln = true
      } catch (err) {
        if (!(err instanceof RefusedError)) throw err
        // Saved now, they would count as those of strangers for good.
        known.trouble = `New comments wait, because GitHub doesn't say whether their authors may write to ${task.repo}. ${err.message}`
        return false
      }
    }
    this.#record(task, () => ({ events: news }), signal)
    return true
  }

  /** GitHub's checks on a commit once all have ended, or none when it has none. Undefined while one still runs, or more may start. */
  async #endedChecks({ id, repo }: Task, commit: string, known: Known, signal: AbortSignal): Promise<FoundCheck[] | undefined> {
    const checks = await findChecks(this.#opts.github, repo, commit, signal, known.answers)
    known.checks = { commit, all: checks.map(({ name, url, result }) => ({ name, url, result })) }
    if (!signal.aborted) this.#opts.store.setPullRequestChecks(id, known.checks)
    // A job that waits for another one only shows up once that has ended. So they must look the same twice.
    const mayStillStart = checks.length === 0 && !hasStoodFor(this.#opts.store.history(id), NO_CHECKS_MS)
    const ended = !mayStillStart && checks.every(({ result }) => result !== undefined) ? resultsOf(commit, checks) : undefined
    const isSettled = ended !== undefined && ended === known.ended
    known.ended = ended
    return isSettled ? checks : undefined
  }
}

/** What GitHub says about the pull request itself, when that is new. */
function statusNews(history: HistoryEntry[], { draft = false, user, mergeable, mergeable_state: state, base, head }: PullRequest, ours: string | undefined, hasRounds: boolean): TaskEvent[] {
  const author = user?.login
  const known = statusOf(history)
  // Until GitHub knows about this very commit, it is as before. With another base than the main branch, that is yours to look after.
  const isKnown = typeof mergeable === 'boolean' && state !== 'unknown' && head.sha === ours
  const isOnMain = base.repo === undefined || base.repo.default_branch === base.ref
  const conflicts = isKnown ? (isOnMain && !mergeable ? (true as const) : undefined) : known.conflicts
  const behind = isKnown ? (isOnMain && state === 'behind' ? (hasRounds ? ('kiln' as const) : ('you' as const)) : undefined) : known.behind
  const isSame = known.draft === draft && known.author === author && known.conflicts === conflicts && known.behind === behind
  return isSame ? [] : [{ type: 'pull_request.status', draft, author, conflicts, behind }]
}

/** The threads that are resolved now, when that is new. */
function threadNews(history: HistoryEntry[], threads: GitHubThread[]): TaskChange {
  const resolved = threads.flatMap(({ isResolved, comment }) => (isResolved ? [comment] : [])).sort((a, b) => a - b)
  const last = history.findLast((entry) => entry.type === 'pull_request.threads')
  const before = last?.type === 'pull_request.threads' ? last.resolved : []
  return String(before) === String(resolved) ? {} : { events: [{ type: 'pull_request.threads', resolved }] }
}

function resolvedNow(history: HistoryEntry[], comment: number): TaskEvent[] {
  const last = history.findLast((entry) => entry.type === 'pull_request.threads')
  const before = last?.type === 'pull_request.threads' ? last.resolved : []
  return before.includes(comment) ? [] : [{ type: 'pull_request.threads', resolved: [...before, comment].sort((a, b) => a - b) }]
}

/** Whether the newest commit has been on the pull request for this long. */
function hasStoodFor(history: HistoryEntry[], ms: number): boolean {
  const last = history.findLast(({ type }) => type === 'pull_request.opened' || type === 'pull_request.pushed' || type === 'round.finished')
  return !last || Date.now() - Date.parse(last.at) >= ms
}

/** How many rounds the factory allows, and how long people get to finish what they are writing. */
interface RoundRules {
  max: number
  quietMs: number
  /** What the task has of the main branch now. */
  base: () => string | undefined
}

const DECISION = 'query($owner: String!, $name: String!, $pull: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $pull) { reviewDecision } } }'

/** Whether a round can start by itself now. */
const mayStart = (task: Task, history: HistoryEntry[]) => !isTakenOver(history) && !openRound(history) && (task.state === 'in_review' || isReadyAsked(task, history))

/** A round that merges the main branch, unless the limit is reached. */
function startUpdate(history: HistoryEntry[], commit: string, update: 'conflicts' | 'behind', { max, base }: RoundRules): TaskChange {
  const { count, limit } = countRounds(history, max)
  if (count >= limit) return { state: 'stuck', reason: `${limitReached(count)} ${update === 'conflicts' ? 'it conflicts with the main branch' : 'it has to be brought up to date with the main branch'}` }
  return { state: 'queued', events: [{ type: 'round.started', round: nextNumber(history), commit, update, base: base() }] }
}

const limitReached = (count: number) => `Kiln worked on this pull request in ${count === 1 ? '1 round' : `${count} rounds`}, which is the limit, and`

/** What to do about checks that have all ended: nothing, a round, or to tell you. */
function react(history: HistoryEntry[], commit: string, checks: PullRequestCheck[], rules: RoundRules): TaskChange {
  const { max: maxRounds, quietMs } = rules
  const failed = checks.filter(({ result }) => result === 'failed')
  const { failed: ours, comments, needsApproval, update } = nextRound(history, checks, quietMs)
  if (update) return startUpdate(history, commit, update, rules)
  if (failed.length === 0 && comments.length === 0) return { state: 'in_review' }
  if (ours.length === 0 && comments.length === 0) {
    const [fails, it] = failed.length === 1 ? ['fails', 'it'] : ['fail', 'them']
    return { state: 'in_review', reason: `${namesOf(failed)} ${fails} on the main branch too, so this change isn't the reason. Kiln leaves ${it} alone.` }
  }
  if (comments.length === 0 && ours.every(({ log }) => log === undefined)) {
    return { state: 'stuck', reason: ours.map(({ name, problem, url }) => [`Kiln can't find out why GitHub's check "${name}" failed.`, problem, url].filter(Boolean).join(' ')).join('\n') }
  }
  const { count, limit } = countRounds(history, maxRounds)
  if (count >= limit) {
    return { state: 'stuck', reason: `${limitReached(count)} ${whatIsLeft(ours, comments.length)}` }
  }
  // Rounds that you allowed on top are yours to use up.
  if (comments.length === 0 && limit === maxRounds && haveComeBack(ours, history)) {
    return { state: 'stuck', reason: `${ours.length === 1 ? 'This check fails' : 'These checks fail'} in the same way as before Kiln worked on ${ours.length === 1 ? 'it' : 'them'}, so another round may not help: ${namesOf(ours)}` }
  }
  return { state: 'queued', events: [{ type: 'round.started', round: nextNumber(history), commit, comments: idsOf(comments), needsApproval }] }
}

/** The same when the checks are as before, but someone commented, or you resolved what they said. */
function reactToComments(task: Task, history: HistoryEntry[], commit: string, rules: RoundRules): TaskChange {
  const checks = pullRequestChecks(history)
  const { ofBots, ofPeople } = commentsForKiln(history)
  const { state } = task
  if ((state === 'in_review' || isReadyAsked(task, history)) && nextRound(history, checks, rules.quietMs).comments.length > 0) return react(history, commit, checks, rules)
  const needsMain = nextRound(history, checks).update !== undefined || isOnlyBehind(task, history)
  return state === 'stuck' && ofBots.length + ofPeople.length === 0 && ownFailures(checks).length === 0 && !openRound(history) && !needsMain ? react(history, commit, checks, rules) : {}
}

/** The comments as a round notes them. */
export const idsOf = (comments: { id: number }[]) => (comments.length > 0 ? comments.map(({ id }) => id) : undefined)

/** Such as `this check fails: test`, or `2 comments have no answer yet`. */
export function whatIsLeft(failed: PullRequestCheck[], comments: number, still = ''): string {
  const checks = failed.length > 0 && `${failed.length === 1 ? `this check${still} fails` : `these checks${still} fail`}: ${namesOf(failed)}`
  const talk = comments > 0 && (comments === 1 ? '1 comment has no answer yet' : `${comments} comments have no answer yet`)
  return [talk, checks].filter(Boolean).join(', and ')
}

export const namesOf = (checks: PullRequestCheck[]) => checks.map(({ name }) => name).join(', ')

/** The number at the end of a pull request's address. */
export const pullNumber = ({ pullRequest }: Task) => Number(pullRequest?.split('/').at(-1))

/** Whether this is what the pull request had until Kiln pushed to it just now. */
function isBeforePush(history: HistoryEntry[], head: string): boolean {
  const pushed = history.findLast((entry) => entry.type === 'round.finished')
  if (pushed?.type !== 'round.finished' || pushed.result !== 'pushed' || pushed.commit === head || Date.now() - Date.parse(pushed.at) > LAG_MS) return false
  return history.some((entry) => entry.type === 'round.started' && entry.round === pushed.round && entry.commit === head)
}

type Talk = Extract<TaskEvent, { type: 'pull_request.reviewed' | 'pull_request.commented' }>

/** GitHub numbers reviews, comments on lines and other comments each on their own. */
const keyOf = (event: Talk) => `${event.type} ${'file' in event && event.file !== undefined ? 'line ' : ''}${event.id}`

const VERDICTS: Record<string, Extract<Talk, { verdict: unknown }>['verdict'] | undefined> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  COMMENTED: 'commented',
}

const said = ({ id, user, body, html_url: url }: Comment) => ({
  id,
  // GitHub shows accounts that are gone under this name.
  by: user?.login ?? 'ghost',
  isBot: user?.type === 'Bot' ? (true as const) : undefined,
  // Notes that GitHub doesn't show either, such as Kiln's own mark.
  text: body?.replace(/<!--[\s\S]*?-->/g, '').trim() ?? '',
  url,
})

const byKiln = ({ body }: Comment) => (isOfKiln(body) ? (true as const) : undefined)

const resultsOf = (commit: string, checks: Pick<FoundCheck, 'name' | 'result'>[]) => JSON.stringify([commit, checks.map(({ name, result }) => [name, result])])

/** Whether these results differ from the last ones in the history. After you handed it back, Kiln has to look at them anew. */
function isNews(history: HistoryEntry[], commit: string, checks: FoundCheck[]): boolean {
  const last = history.findLast((entry) => entry.type === 'pull_request.checked' || entry.type === 'pull_request.handed_back')
  return last?.type !== 'pull_request.checked' || resultsOf(last.commit, last.checks) !== resultsOf(commit, checks)
}
