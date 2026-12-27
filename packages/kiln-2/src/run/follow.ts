import { type Answers, type GitHubApi, orNone } from '../github.js'
import { SourceDownError } from '../sources/source.js'
import type { FollowInfo, HistoryEntry, PullRequestCheck, Task, TaskChange, TaskEvent, TaskStore } from '../store.js'
import { lastCommit } from './pull-request.js'

const CHECK_EVERY_MS = 60_000
/** While little of GitHub's limit is left, so that opening pull requests still works. */
const CHECK_SELDOM_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60 * 1000
/** Times on GitHub are in whole seconds, so something newer can carry the same one. */
const SETTLED_MS = 5000

/** The parts of GitHub's answers that Kiln uses. */
interface User {
  login: string
  type: string
}
interface PullRequest {
  state: 'open' | 'closed'
  merged: boolean
  merged_by: User | null
  merge_commit_sha: string | null
  updated_at: string
  head: { sha: string }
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
interface CheckRun {
  name: string
  status: string
  conclusion: string | null
  html_url: string | null
}
interface CommitStatus {
  context: string
  state: string
  target_url: string | null
}

export interface FollowerOptions {
  store: TaskStore
  github: GitHubApi
  /** Moves the task to what its pull request has now. Undefined when it is there already. */
  takeOver: (task: Task, pull: number, signal: AbortSignal) => Promise<TaskChange | undefined>
  checkEveryMs?: number
}

/** What is known about one pull request while Kiln runs. Losing it costs a few requests, and nothing else. */
interface Known {
  answers: Answers
  /** Its last change that Kiln has read the reviews and comments for. */
  read?: string
  /** Checks that had all ended at the last look. More can still start. */
  ended?: string
  info: FollowInfo
}

/**
 * Looks at the pull request of every task in review, about once a minute. What it finds goes into the task's history,
 * and it only adds what isn't there yet. So a look can be cut off anywhere, and the next one adds the rest.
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
    const tasks = this.#opts.store.inState('in_review')
    for (const id of this.#known.keys()) if (!tasks.some((task) => task.id === id)) this.#known.delete(id)
    const lookedAt = ({ id }: Task) => this.info(id).lookedAt ?? ''
    // When GitHub's limit ends a round early, the next one starts with those that were left out.
    tasks.sort((a, b) => lookedAt(a).localeCompare(lookedAt(b)))

    for (const task of tasks) {
      const known: Known = this.#known.get(task.id) ?? { answers: new Map(), info: {} }
      this.#known.set(task.id, known)
      try {
        await this.#lookAt(task, known, signal)
        if (signal.aborted) return
        known.info = { lookedAt: new Date().toISOString() }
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
        known.info = { lookedAt: new Date().toISOString(), problem }
      }
    }
  }

  async #lookAt(task: Task, known: Known, signal: AbortSignal): Promise<void> {
    const { github, takeOver } = this.#opts
    const pull = Number(task.pullRequest?.split('/').at(-1))
    const repo = `/repos/${task.repo}`
    const found = await orNone(github.ask<PullRequest>(`${repo}/pulls/${pull}`, signal, { known: known.answers }))
    if (!found) throw new Error(`GitHub doesn't show this pull request any more. Check that your GitHub token may still read ${task.repo}.`)

    // Any comment or review changes this time.
    if (found.updated_at !== known.read) {
      this.#record(task, await this.#readTalk(repo, pull, known, signal), signal)
      if (Date.now() - Date.parse(found.updated_at) > SETTLED_MS) known.read = found.updated_at
    }

    if (found.merged) {
      const merged: TaskEvent = { type: 'pull_request.merged', by: found.merged_by?.login, commit: found.merge_commit_sha ?? undefined }
      this.#record(task, () => ({ events: [merged], state: 'done' }), signal)
      return
    }
    if (found.state === 'closed') {
      this.#record(task, () => ({ events: [{ type: 'pull_request.closed' }], state: 'cancelled', reason: 'The pull request was closed without being merged.' }), signal)
      return
    }

    if (found.head.sha !== lastCommit(this.#opts.store.history(task.id), task)) {
      const change = await takeOver(task, pull, signal)
      if (change) this.#record(task, () => change, signal)
    }
    const checks = await this.#readChecks(repo, found.head.sha, known, signal)
    if (checks) this.#record(task, (history) => ({ events: isNews(history, found.head.sha, checks) ? [{ type: 'pull_request.checked', commit: found.head.sha, checks }] : [] }), signal)
  }

  /** Saves what is new, unless the task has been ended meanwhile. */
  #record({ id }: Task, change: (history: HistoryEntry[]) => TaskChange, signal: AbortSignal): void {
    // The store may be closed by now.
    if (signal.aborted) return
    const { store } = this.#opts
    // Nothing here waits, so the task can't change in between.
    if (store.get(id)?.state !== 'in_review') return
    const news = change(store.history(id))
    if (news.state !== undefined || news.events?.length) store.record(id, news)
  }

  /** Gives the reviews and comments that a history doesn't have yet, oldest first. */
  async #readTalk(repo: string, pull: number, { answers }: Known, signal: AbortSignal): Promise<(history: HistoryEntry[]) => TaskChange> {
    const { github } = this.#opts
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
        return { type: 'pull_request.commented', ...said(comment), file: comment.path, line, replyTo: comment.in_reply_to_id }
      }),
      ...comments.map((comment): Talk => ({ type: 'pull_request.commented', ...said(comment) })),
    ]
    return (history) => {
      const has = new Set(history.flatMap((entry) => (entry.type === 'pull_request.reviewed' || entry.type === 'pull_request.commented' ? [keyOf(entry)] : [])))
      return { events: events.filter((event) => !has.has(keyOf(event))) }
    }
  }

  /** How GitHub's checks on a commit ended. Undefined while one still runs, or more may start. */
  async #readChecks(repo: string, commit: string, known: Known, signal: AbortSignal): Promise<PullRequestCheck[] | undefined> {
    const { github } = this.#opts
    const runs: CheckRun[] = []
    for (let page = 1; ; page++) {
      const answer = await github.ask<{ total_count: number; check_runs: CheckRun[] }>(`${repo}/commits/${commit}/check-runs?per_page=100&page=${page}`, signal, { known: known.answers })
      runs.push(...answer.check_runs)
      if (answer.check_runs.length === 0 || runs.length >= answer.total_count) break
    }
    const { statuses } = await github.ask<{ statuses: CommitStatus[] }>(`${repo}/commits/${commit}/status?per_page=100`, signal, { known: known.answers })
    const isOver = runs.every(({ status }) => status === 'completed') && statuses.every(({ state }) => state !== 'pending')
    const checks = [
      ...runs.map(({ name, conclusion, html_url: url }): PullRequestCheck => ({ name, result: RESULTS[conclusion ?? ''] ?? 'failed', url: url ?? undefined })),
      ...statuses.map(({ context, state, target_url: url }): PullRequestCheck => ({ name: context, result: state === 'success' ? 'passed' : 'failed', url: url ?? undefined })),
    ].sort((a, b) => a.name.localeCompare(b.name))
    // A job that waits for another one only shows up once that has ended. So they must look the same twice.
    const ended = isOver && checks.length > 0 ? resultsOf(commit, checks) : undefined
    const isSettled = ended !== undefined && ended === known.ended
    known.ended = ended
    return isSettled ? checks : undefined
  }
}

type Talk = Extract<TaskEvent, { type: 'pull_request.reviewed' | 'pull_request.commented' }>

/** GitHub numbers reviews, comments on lines and other comments each on their own. */
const keyOf = (event: Talk) => `${event.type} ${'file' in event && event.file !== undefined ? 'line ' : ''}${event.id}`

const VERDICTS: Record<string, Extract<Talk, { verdict: unknown }>['verdict'] | undefined> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes requested',
  COMMENTED: 'commented',
}

const RESULTS: Record<string, PullRequestCheck['result'] | undefined> = { success: 'passed', neutral: 'skipped', skipped: 'skipped' }

const said = ({ id, user, body, html_url: url }: Comment) => ({
  id,
  // GitHub shows accounts that are gone under this name.
  by: user?.login ?? 'ghost',
  isBot: user?.type === 'Bot' ? (true as const) : undefined,
  text: body?.trim() ?? '',
  url,
})

const resultsOf = (commit: string, checks: PullRequestCheck[]) => JSON.stringify([commit, checks.map(({ name, result }) => [name, result])])

/** Whether these results differ from the last ones in the history. */
function isNews(history: HistoryEntry[], commit: string, checks: PullRequestCheck[]): boolean {
  const last = history.findLast((entry) => entry.type === 'pull_request.checked')
  return last?.type !== 'pull_request.checked' || resultsOf(last.commit, last.checks) !== resultsOf(commit, checks)
}
