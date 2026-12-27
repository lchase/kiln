import { blockersInText } from './blockers.js'
import { type Answers, GitHubApi, mayWrite, orNone, RefusedError } from '../github.js'
import { PROGRESS, type Progress } from '../task.js'
import type { Blocker, ReadyItem, ReadyList, Source, SourceItem, StatusReport } from './source.js'

const PAGE = 100

/** The parts of GitHub's issue that Kiln uses. */
interface Issue {
  number: number
  title: string
  body: string | null
  html_url: string
  state: string
  state_reason?: string | null
  created_at: string
  updated_at: string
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
  github?: GitHubApi
}

/** Open issues with your label, in the factory's repositories. */
export class GitHubIssues implements Source {
  readonly name = 'github'
  readonly title = 'GitHub issues'
  readonly ready: string
  readonly report?: StatusReport
  readonly #label: string
  readonly #github: GitHubApi
  /** What GitHub said about single issues. Asking again is free while nothing changed. */
  readonly #known: Answers = new Map()

  constructor({ label, statusLabels = {}, github = new GitHubApi() }: GitHubOptions) {
    this.ready = `Open issues with the label "${label}"`
    this.#label = label
    this.#github = github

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

  async blockersOf(key: string, signal: AbortSignal): Promise<Blocker[]> {
    const [repo, number] = key.split('#') as [string, string]
    const issue = await this.#issue(repo, number, signal)
    return issue ? this.#blockers(repo, issue, signal) : []
  }

  /** Leaves every label alone that isn't one of `statusLabels`. */
  async #showStatus(key: string, label: string | undefined, statusLabels: string[], signal: AbortSignal): Promise<void> {
    const [repo, number] = key.split('#') as [string, string]
    const issue = await this.#issue(repo, number, signal)
    // Deleted, so there is nothing to show it on.
    if (!issue) return
    const has = new Set(labelNames(issue))
    const labels = `/repos/${repo}/issues/${number}/labels`
    if (label && !has.has(label.toLowerCase())) await this.#github.ask(labels, signal, { method: 'POST', body: { labels: [label] } })
    for (const old of statusLabels) {
      if (old === label || !has.has(old.toLowerCase())) continue
      await orNone(this.#github.ask(`${labels}/${encodeURIComponent(old)}`, signal, { method: 'DELETE' }))
    }
  }

  async #labelled(repo: string, signal: AbortSignal): Promise<Issue[]> {
    const issues: Issue[] = []
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({ labels: this.#label, state: 'open', per_page: String(PAGE), page: String(page) })
      const more = await this.#github.ask<Issue[]>(`/repos/${repo}/issues?${query}`, signal)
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
    return (await mayWrite(this.#github, repo, user.login, signal)) ? undefined : `${user.login} wrote it, and can't write to ${repo}`
  }

  /** GitHub's own links, and the ones that are only in the text. */
  async #blockers(repo: string, { number, body }: Issue, signal: AbortSignal): Promise<Blocker[]> {
    const linked = await this.#github.ask<Issue[]>(`/repos/${repo}/issues/${number}/dependencies/blocked_by?per_page=${PAGE}`, signal, { known: this.#known })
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
    return orNone(this.#github.ask<T>(target, signal, { known: this.#known }))
  }
}

/** In lower case, because GitHub ignores case in them. */
const labelNames = ({ labels }: Issue) => labels.map((label) => (typeof label === 'string' ? label : (label.name ?? '')).toLowerCase())

const toItem = (repo: string, { number, title, html_url, updated_at }: Issue): ReadyItem => ({ key: `${repo}#${number}`, title, url: html_url, changedAt: updated_at })

function stateOf({ state, state_reason: reason }: Issue): Blocker['state'] {
  if (state === 'open') return 'open'
  return reason === 'not_planned' || reason === 'duplicate' ? 'dropped' : 'done'
}

/** `https://github.com/owner/repo/issues/12` is `owner/repo#12`. */
const keyFromUrl = (url: string) => new URL(url).pathname.slice(1).replace(/\/(?:issues|pull)\//, '#')
