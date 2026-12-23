import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { blockersInText } from './blockers.js'
import { PROGRESS, type Progress } from '../task.js'
import { SourceDownError, type Blocker, type ReadyItem, type ReadyList, type Source, type SourceItem, type StatusReport } from './source.js'

const PAGE = 100
const TIMEOUT_MS = 20_000
const CAN_WRITE = new Set(['admin', 'write'])

/** The parts of GitHub's issue that Kiln uses. */
interface Issue {
  number: number
  title: string
  body: string | null
  html_url: string
  state: string
  created_at: string
  user: { login: string } | null
  labels: (string | { name?: string })[]
  /** Only there when it is a pull request, which GitHub lists as an issue too. */
  pull_request?: unknown
}

export interface GitHubOptions {
  /** The label that marks an issue as ready. */
  label: string
  /** The label for each status. Without any, Kiln writes nothing to GitHub. */
  statusLabels?: Partial<Record<Progress, string>>
  api?: string
  token?: () => Promise<string | undefined>
}

/** GitHub answered, but not with what Kiln asked for. */
class RefusedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Open issues with your label, in the factory's repositories. */
export class GitHubIssues implements Source {
  readonly name = 'github'
  readonly title = 'GitHub issues'
  readonly ready: string
  readonly report?: StatusReport
  readonly #label: string
  readonly #api: string
  readonly #findToken: () => Promise<string | undefined>
  #token: string | undefined

  constructor({ label, statusLabels = {}, api = 'https://api.github.com', token = findToken }: GitHubOptions) {
    this.ready = `Open issues with the label "${label}"`
    this.#label = label
    this.#api = api
    this.#findToken = token

    const names = [label, ...Object.values(statusLabels)].map((name) => name.toLowerCase())
    if (new Set(names).size < names.length) throw new Error('config.json: the label for ready issues and those in statusLabels must all differ')
    if (names.length > 1) {
      this.report = {
        supported: PROGRESS.filter((progress) => statusLabels[progress]),
        send: (key, progress, signal) => this.#showStatus(key, progress && statusLabels[progress], Object.values(statusLabels), signal),
      }
    }
  }

  async list(repositories: string[], signal: AbortSignal): Promise<ReadyList> {
    const found: (ReadyItem & { createdAt: string })[] = []
    const problems: string[] = []
    for (const repo of repositories) {
      try {
        for (const issue of await this.#labelled(repo, signal)) {
          if (!issue.pull_request) found.push({ ...toItem(repo, issue), createdAt: issue.created_at })
        }
      } catch (err) {
        if (!(err instanceof RefusedError)) throw err
        problems.push(
          err.status === 404 ? `GitHub shows no repository ${repo}. Check its name, and that your GitHub token may read it.` : `${repo}: ${err.message}`,
        )
      }
    }
    found.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return { items: found.map(({ createdAt: _, ...item }) => item), problems }
  }

  async read(key: string, signal: AbortSignal): Promise<SourceItem | undefined> {
    const [repo, number] = key.split('#') as [string, string]
    const issue = await this.#issue(repo, number, signal)
    if (!issue || issue.state !== 'open' || issue.pull_request || !this.#isReady(issue)) return undefined

    const item = { ...toItem(repo, issue), repo, text: issue.body ?? '', blockedBy: [] }
    const skip = await this.#whyNotTrusted(repo, issue, signal)
    return skip ? { ...item, skip } : { ...item, blockedBy: await this.#blockers(repo, issue, signal) }
  }

  /** Leaves every label alone that isn't one of `statusLabels`. */
  async #showStatus(key: string, label: string | undefined, statusLabels: string[], signal: AbortSignal): Promise<void> {
    const [repo, number] = key.split('#') as [string, string]
    const issue = await this.#issue(repo, number, signal)
    // Deleted, so there is nothing to show it on.
    if (!issue) return
    const has = new Set(labelNames(issue))
    const labels = `/repos/${repo}/issues/${number}/labels`
    if (label && !has.has(label.toLowerCase())) await this.#ask(labels, signal, { method: 'POST', body: { labels: [label] } })
    for (const old of statusLabels) {
      if (old === label || !has.has(old.toLowerCase())) continue
      await orNone(this.#ask(`${labels}/${encodeURIComponent(old)}`, signal, { method: 'DELETE' }))
    }
  }

  async #labelled(repo: string, signal: AbortSignal): Promise<Issue[]> {
    const issues: Issue[] = []
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({ labels: this.#label, state: 'open', per_page: String(PAGE), page: String(page) })
      const more = await this.#ask<Issue[]>(`/repos/${repo}/issues?${query}`, signal)
      issues.push(...more)
      if (more.length < PAGE) return issues
    }
  }

  #isReady(issue: Issue): boolean {
    return labelNames(issue).includes(this.#label.toLowerCase())
  }

  /** The text tells an agent what to do, so it must come from someone who could change the code anyway. */
  async #whyNotTrusted(repo: string, { user }: Issue, signal: AbortSignal): Promise<string | undefined> {
    if (!user) return "Its author's GitHub account is gone, so Kiln can't tell if they may write to the repository"
    const answer = await this.#getOrNone<{ permission: string }>(`/repos/${repo}/collaborators/${encodeURIComponent(user.login)}/permission`, signal)
    return CAN_WRITE.has(answer?.permission ?? 'none') ? undefined : `${user.login} wrote it, and can't write to ${repo}`
  }

  /** GitHub's own links, and the ones that are only in the text. */
  async #blockers(repo: string, { number, body }: Issue, signal: AbortSignal): Promise<Blocker[]> {
    const linked = await this.#ask<Issue[]>(`/repos/${repo}/issues/${number}/dependencies/blocked_by?per_page=${PAGE}`, signal)
    const blockers = new Map(linked.map((issue) => [keyFromUrl(issue.html_url), stateOf(issue)]))
    for (const key of blockersInText(body ?? '', repo)) {
      if (blockers.has(key)) continue
      const [blockerRepo, blockerNumber] = key.split('#') as [string, string]
      const issue = await this.#issue(blockerRepo, blockerNumber, signal)
      blockers.set(key, issue ? stateOf(issue) : 'missing')
    }
    return [...blockers].map(([key, state]) => ({ key, state }))
  }

  #issue(repo: string, number: string, signal: AbortSignal): Promise<Issue | undefined> {
    return this.#getOrNone<Issue>(`/repos/${repo}/issues/${number}`, signal)
  }

  #getOrNone<T>(target: string, signal: AbortSignal): Promise<T | undefined> {
    return orNone(this.#ask<T>(target, signal))
  }

  async #ask<T>(target: string, signal: AbortSignal, { method = 'GET', body: sent }: { method?: string; body?: object } = {}): Promise<T> {
    this.#token ??= await this.#findToken()
    if (!this.#token) {
      throw new SourceDownError('Kiln has no access to GitHub. Run "gh auth login", or start Kiln with GITHUB_TOKEN set.')
    }
    let res: Response
    let body: unknown
    try {
      res = await fetch(this.#api + target, {
        method,
        ...(sent ? { body: JSON.stringify(sent) } : {}),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.#token}`,
          'user-agent': 'kiln2',
          'x-github-api-version': '2022-11-28',
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      })
      body = await res.json().catch((err: unknown) => {
        // An error page isn't JSON. Its status says enough.
        if (res.ok) throw err
      })
    } catch {
      throw new SourceDownError("GitHub can't be reached. Check your connection, or https://www.githubstatus.com.")
    }
    if (res.ok) return body as T

    if (res.status === 401) {
      // Look for a new one next time.
      this.#token = undefined
      throw new SourceDownError('GitHub refused your credentials. They may have expired. Run "gh auth login", or start Kiln with a new GITHUB_TOKEN.')
    }
    if (res.status >= 500) throw new SourceDownError(`GitHub has a problem of its own (it answered ${res.status}).`)
    const retryAt = limitEnds(res)
    if (retryAt) throw new SourceDownError('GitHub takes no more requests for now, because its limit is used up.', retryAt)
    const { message } = (body ?? {}) as { message?: string }
    throw new RefusedError(res.status, `GitHub answered ${res.status}${message ? `: ${message}` : ''}`)
  }
}

async function orNone<T>(answer: Promise<T>): Promise<T | undefined> {
  try {
    return await answer
  } catch (err) {
    // 410: the issue was deleted.
    if (err instanceof RefusedError && (err.status === 404 || err.status === 410)) return undefined
    throw err
  }
}

/** In lower case, because GitHub ignores case in them. */
const labelNames = ({ labels }: Issue) => labels.map((label) => (typeof label === 'string' ? label : (label.name ?? '')).toLowerCase())

const toItem = (repo: string, { number, title, html_url }: Issue): ReadyItem => ({ key: `${repo}#${number}`, title, url: html_url })

const stateOf = ({ state }: Issue): Blocker['state'] => (state === 'open' ? 'open' : 'done')

/** `https://github.com/owner/repo/issues/12` is `owner/repo#12`. */
const keyFromUrl = (url: string) => new URL(url).pathname.slice(1).replace(/\/(?:issues|pull)\//, '#')

/** When GitHub will answer again, if this is its rate limit. */
function limitEnds({ status, headers }: Response): Date | undefined {
  if (status !== 403 && status !== 429) return undefined
  const seconds = Number(headers.get('retry-after'))
  if (seconds > 0) return new Date(Date.now() + seconds * 1000)
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (headers.get('x-ratelimit-remaining') === '0' && reset > 0) return new Date(reset * 1000)
  return status === 429 ? new Date(Date.now() + 60_000) : undefined
}

/** The same places the GitHub CLI looks, then the CLI's own login. */
async function findToken(): Promise<string | undefined> {
  const fromEnv = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (fromEnv) return fromEnv
  try {
    const { stdout } = await promisify(execFile)('gh', ['auth', 'token'])
    return stdout.trim() || undefined
  } catch {
    // Not installed, or not signed in.
    return undefined
  }
}
