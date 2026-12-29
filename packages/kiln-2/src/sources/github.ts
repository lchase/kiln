import type { Automation } from '../factory/types.js'
import { blockersInText } from './blockers.js'
import { ruleIn } from './findings.js'
import { isSame } from './pulls.js'
import { type Answers, BOT, GitHubApi, mayWrite, orNone, RefusedError } from '../github.js'
import { PROGRESS, type Progress } from '../task.js'
import { isNumberAlone, namedInFile, partsOf } from './markdown.js'
import type { Blocker, ReadyItem, ReadyList, Source, SourceItem, SourcePart, SourcePlan, StatusReport } from './source.js'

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
  user: { login: string; type?: string } | null
  labels: (string | { name?: string })[]
  /** Only there when it is a pull request, which GitHub lists as an issue too. */
  pull_request?: unknown
  sub_issues_summary?: { total: number }
}

/** The issues that a kind of work takes from bots. */
export type BotIssues = Pick<Automation, 'trustedBots' | 'labels' | 'repositories'>

export interface GitHubOptions {
  /** The label that marks an issue as ready. With several, any of them does. */
  label: string | string[]
  /** Only looks in these, by `owner/name`. */
  only?: string[]
  /** The bots whose issues it gives too. */
  trustedBots?: string[]
  /** Kinds of work that trust bots of their own. The issues that those get are left out here. */
  leftTo?: BotIssues[]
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
  readonly #labels: string[]
  readonly #only?: string[]
  readonly #trustedBots: string[]
  readonly #leftTo: BotIssues[]
  readonly #github: GitHubApi
  /** What GitHub said about single issues. Asking again is free while nothing changed. */
  readonly #known: Answers = new Map()

  constructor({ label, only, trustedBots = [], leftTo = [], statusLabels = {}, github = new GitHubApi() }: GitHubOptions) {
    this.#labels = [label].flat()
    this.#only = only
    this.#trustedBots = trustedBots
    this.#leftTo = leftTo
    this.ready = `Open issues${only ? ` in ${only.join(' and ')}` : ''} with the label ${this.#labels.map((name) => `"${name}"`).join(' or ')}${trustedBots.length > 0 ? `, also those by ${trustedBots.join(' and ')}` : ''}`
    this.#github = github

    const ready = new Set(this.#labels.map((name) => name.toLowerCase()))
    const statuses = Object.values(statusLabels).map((name) => name.toLowerCase())
    if (new Set([...ready, ...statuses]).size < ready.size + statuses.length) throw new Error('config.json: the label for ready issues and those in statusLabels must all differ')
    if (statuses.length > 0) {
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
      if (this.#only && !this.#only.includes(repo)) continue
      try {
        for (const issue of await this.#labelled(repo, signal)) {
          if (!issue.pull_request && !this.#isLeft(repo, issue)) found.push({ ...toItem(repo, issue), createdAt: issue.created_at })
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
    if (!issue || issue.state !== 'open' || issue.pull_request || !this.#isReady(repo, issue)) return undefined

    const item = { ...toItem(repo, issue), repo, text: issue.body ?? '', blockedBy: [] }
    // What a tool writes orders nothing, so only GitHub's own links count, which take a person or the tool's own rights.
    if (this.#isTrusted(issue)) return { ...item, reportedBy: issue.user!.login, createdAt: issue.created_at, blockedBy: await this.#blockers(repo, { ...issue, body: null }, signal) }
    const skip = await this.#whyNotTrusted(repo, issue, signal)
    return skip ? { ...item, skip } : { ...item, blockedBy: await this.#blockers(repo, issue, signal) }
  }

  async blockersOf(key: string, signal: AbortSignal): Promise<Blocker[]> {
    const [repo, number] = key.split('#') as [string, string]
    const issue = await this.#issue(repo, number, signal)
    return issue ? this.#blockers(repo, this.#isTrusted(issue) ? { ...issue, body: null } : issue, signal) : []
  }

  async readPlan(key: string, repositories: string[], signal: AbortSignal): Promise<SourcePlan | undefined> {
    const [repo, number] = key.split('#') as [string, string]
    const issue = await this.#issue(repo, number, signal)
    if (!issue || issue.state !== 'open' || issue.pull_request || !this.#isReady(repo, issue)) return undefined
    const plan = { ...toItem(repo, issue), repo }
    const skip = await this.#whyNotTrusted(repo, issue, signal)
    if (skip) return { ...plan, skip, parts: [] }
    const inFactory = new Set(repositories.map((other) => other.toLowerCase()))
    const parts: SourcePart[] = []
    for (const part of await this.#github.askAll<Issue>(`/repos/${repo}/issues/${number}/sub_issues?`, signal, this.#known)) parts.push(await this.#part(part, inFactory, signal))
    return { ...plan, parts }
  }

  async parentOf(key: string, signal: AbortSignal): Promise<string | undefined> {
    const [repo, number] = key.split('#') as [string, string]
    const parent = await this.#getOrNone<Issue>(`/repos/${repo}/issues/${number}/parent`, signal)
    if (parent?.state !== 'open') return undefined
    const parentKey = keyFromUrl(parent.html_url)
    return this.#isReady(parentKey.split('#')[0]!, parent) ? parentKey : undefined
  }

  /** Only reads the text of an issue that Kiln may build. */
  async #part(issue: Issue, inFactory: Set<string>, signal: AbortSignal): Promise<SourcePart> {
    const key = keyFromUrl(issue.html_url)
    const [repo] = key.split('#') as [string]
    const { isPlan, ...item } = toItem(repo, issue)
    const part = { ...item, repo, text: '', state: stateOf(issue), blockedBy: [], linked: [], needsRelease: [], unplaced: [] }
    if (part.state !== 'open') return part
    if (!inFactory.has(repo.toLowerCase())) return { ...part, skip: `The factory doesn't list its repository, ${repo}` }
    if (isPlan) return { ...part, skip: 'It has sub-issues of its own, and Kiln reads only one level' }
    const skip = await this.#whyNotTrusted(repo, issue, signal)
    if (skip) return { ...part, skip }

    const text = issue.body ?? ''
    const linked = await this.#links(repo, issue.number, signal)
    const named = namedInFile(text.replace(/\r\n?/g, '\n')).map(({ words, isRelease }) => ({ words, isRelease, keys: blockersInText(`Blocked by ${words}`, repo) }))
    const blockedBy = await this.#withStates(linked, named.flatMap(({ keys }) => keys), signal)
    return { ...part, text, blockedBy, linked: [...linked.keys()], needsRelease: [...new Set(named.flatMap(({ isRelease, keys }) => (isRelease ? keys : [])))], unplaced: named.flatMap(({ words, keys }) => (keys.length > 0 ? partsOf(words).map((part) => part.trim()).filter((part) => isNumberAlone(part) && !part.includes('#')) : [words])) }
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
    // GitHub only gives issues that have every label it is asked for.
    const issues = new Map<number, Issue>()
    for (const label of this.#labels) {
      const query = new URLSearchParams({ labels: label, state: 'open' })
      for (const issue of await this.#github.askAll<Issue>(`/repos/${repo}/issues?${query}`, signal)) issues.set(issue.number, issue)
    }
    return [...issues.values()]
  }

  #isReady(repo: string, issue: Issue): boolean {
    if (this.#only && !this.#only.some((other) => other.toLowerCase() === repo.toLowerCase())) return false
    const has = labelNames(issue)
    return this.#labels.some((label) => has.includes(label.toLowerCase()))
  }

  #isTrusted = ({ user }: Pick<Issue, 'user'>): boolean => isBot(user) && this.#trustedBots.some((name) => isSame(name, user!.login))

  /** Whether another kind of work names its author, and this one doesn't. */
  #isLeft(repo: string, issue: Issue): boolean {
    if (!isBot(issue.user) || this.#isTrusted(issue)) return false
    const has = labelNames(issue)
    return this.#leftTo.some(({ trustedBots = [], labels, repositories }) =>
      trustedBots.some((name) => isSame(name, issue.user!.login)) && labels.some((label) => has.includes(label.toLowerCase())) && (repositories?.some((other) => isSame(other, repo)) ?? true))
  }

  /** The text tells an agent what to do, so it must come from someone who could change the code anyway. */
  async #whyNotTrusted(repo: string, { user }: Pick<Issue, 'user'>, signal: AbortSignal): Promise<string | undefined> {
    if (!user) return "Its author's GitHub account is gone, so Kiln can't tell if they may write to the repository. Open a new issue with the same text"
    if (this.#isTrusted({ user })) return `${user.login} wrote it, which is a bot. Kiln takes in single issues of bots that you trust, but no plans or parts of one`
    if (isBot(user)) return `${user.login} wrote it, which is a bot, and ${this.#trustedBots.length > 0 ? "this kind of work doesn't name it" : 'nothing here says that you trust it'}. An automation for such issues can name it under trustedBots. Or open an issue of your own with that text`
    return (await mayWrite(this.#github, repo, user.login, signal, this.#known)) ? undefined : `${user.login} wrote it, and can't write to ${repo}. If you want it built, open an issue of your own with that text`
  }

  /** GitHub's own links, and the ones that are only in the text. */
  async #blockers(repo: string, { number, body }: Issue, signal: AbortSignal): Promise<Blocker[]> {
    return this.#withStates(await this.#links(repo, number, signal), blockersInText(body ?? '', repo), signal)
  }

  async #links(repo: string, number: number, signal: AbortSignal): Promise<Map<string, Blocker['state']>> {
    const linked = await this.#github.ask<Issue[]>(`/repos/${repo}/issues/${number}/dependencies/blocked_by?per_page=${PAGE}`, signal, { known: this.#known })
    return new Map(linked.map((issue) => [keyFromUrl(issue.html_url), stateOf(issue)]))
  }

  async #withStates(linked: Map<string, Blocker['state']>, named: string[], signal: AbortSignal): Promise<Blocker[]> {
    const blockers = new Map(linked)
    for (const key of named) {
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

const isBot = (user: Issue['user']) => user !== null && (user.type === 'Bot' || user.login.toLowerCase().endsWith(BOT))

/** In lower case, because GitHub ignores case in them. */
const labelNames = ({ labels }: Issue) => labels.map((label) => (typeof label === 'string' ? label : (label.name ?? '')).toLowerCase())

function toItem(repo: string, { number, title, body, html_url, updated_at, sub_issues_summary: parts }: Issue): ReadyItem {
  const rule = ruleIn(`${title}\n${body ?? ''}`)
  return { key: `${repo}#${number}`, title, url: html_url, changedAt: updated_at, ...(rule ? { rule } : {}), ...(parts && parts.total > 0 ? { isPlan: true } : {}) }
}

function stateOf({ state, state_reason: reason }: Issue): Blocker['state'] {
  if (state === 'open') return 'open'
  return reason === 'not_planned' || reason === 'duplicate' ? 'dropped' : 'done'
}

/** `https://github.com/owner/repo/issues/12` is `owner/repo#12`. */
const keyFromUrl = (url: string) => new URL(url).pathname.slice(1).replace(/\/(?:issues|pull)\//, '#')
