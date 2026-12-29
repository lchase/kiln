import { type Answers, type GitHubApi, mayWrite, orNone, RefusedError } from '../github.js'
import { BRANCH_PREFIX } from '../settings.js'
import type { ReviewedPull, Task } from '../task.js'
import type { ReadyItem, ReadyList, Source, SourceItem } from './source.js'

/** The parts of GitHub's pull request that Kiln uses. */
interface Pull {
  number: number
  title: string
  body: string | null
  html_url: string
  state: string
  draft?: boolean
  /** Only there when it is read alone. */
  merged?: boolean
  created_at: string
  updated_at: string
  user: { login: string } | null
  head: { ref: string }
  base: { ref: string }
  requested_reviewers?: { login: string }[] | null
  requested_teams?: { slug: string }[] | null
}

/** Something that happened on GitHub. Most kinds have neither a reviewer nor a team. */
interface RequestEvent {
  event: string
  created_at: string
  requested_reviewer?: { login: string } | null
  requested_team?: { slug: string } | null
}

export interface ReviewOptions {
  /** Only looks in these, by `owner/name`. */
  only?: string[]
  /** Requests to these teams count too, each by its short name or as `owner/name`. */
  teams?: string[]
  github: GitHubApi
}

/** Open pull requests of others, in the factory's repositories, that ask for your review. */
export class ReviewRequests implements Source {
  readonly name = 'review'
  readonly title = 'Review requests'
  readonly ready: string
  readonly #only?: string[]
  readonly #teams: string[]
  readonly #github: GitHubApi
  /** What GitHub said before. Asking again is free while nothing changed. */
  readonly #known: Answers = new Map()

  constructor({ only, teams = [], github }: ReviewOptions) {
    this.#only = only
    this.#teams = teams
    this.#github = github
    this.ready = `Open pull requests${only ? ` in ${only.join(' and ')}` : ''} that ask for your review${teams.length > 0 ? `, or that of the team ${teams.join(' or ')}` : ''}`
  }

  async list(repositories: string[], signal: AbortSignal): Promise<ReadyList> {
    const me = await this.#me(signal)
    const found: (ReadyItem & { createdAt: string })[] = []
    const problems: string[] = []
    for (const repo of repositories) {
      if (this.#only && !this.#only.includes(repo)) continue
      try {
        for (const pull of await this.#github.askAll<Pull>(`/repos/${repo}/pulls?state=open`, signal, this.#known)) {
          if (this.#asked(repo, pull, me)) found.push({ ...toItem(repo, pull), createdAt: pull.created_at })
        }
      } catch (err) {
        if (!(err instanceof RefusedError)) throw err
        problems.push(err.status === 404 ? `GitHub shows no repository ${repo}. Check its name, and that your GitHub token may read it.` : `${repo}: ${err.message}`)
      }
    }
    found.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return { items: found.map(({ createdAt: _, ...item }) => item), problems }
  }

  async read(key: string, signal: AbortSignal): Promise<SourceItem | undefined> {
    const [repo] = key.split('#') as [string]
    const pull = await this.#pull(key, signal)
    const asked = pull?.state === 'open' && this.#asked(repo, pull, await this.#me(signal))
    if (!pull || !asked) return undefined
    const item = toSourceItem(repo, pull, asked)
    const skip = await this.#whyNotTrusted(repo, pull, signal)
    return skip ? { ...item, skip } : item
  }

  /** GitHub takes the request away once you reviewed, but not when Kiln posted nothing. So only one that was made later counts. */
  async isAskedAgain(key: string, since: string, signal: AbortSignal): Promise<boolean> {
    const [repo, number] = key.split('#') as [string, string]
    const me = await this.#me(signal)
    const [owner] = repo.split('/')
    const events = await this.#github.askAll<RequestEvent>(`/repos/${repo}/issues/${number}/events?`, signal, this.#known)
    return events.some(
      ({ event, created_at: at, requested_reviewer: person, requested_team: team }) =>
        event === 'review_requested' && Date.parse(at) > Date.parse(since) &&
        (isSame(person?.login ?? '', me) || (team != null && this.#teams.some((name) => isSame(name, team.slug) || isSame(name, `${owner}/${team.slug}`)))),
    )
  }

  async blockersOf(): Promise<[]> {
    return []
  }

  /** One that you hand over yourself, so it can be anyone's, and a draft. Throws when there is nothing to review. */
  async readByHand(key: string, signal: AbortSignal): Promise<SourceItem> {
    const [repo, number] = key.split('#') as [string, string]
    const pull = await this.#pull(key, signal)
    if (!pull) throw new Error(`GitHub shows no pull request #${number} in ${repo}. Check the link, and that your GitHub token may read it`)
    if (pull.state !== 'open') throw new Error(`Pull request #${number} is already ${pull.merged ? 'merged' : 'closed'}`)
    return toSourceItem(repo, pull, { byHand: true })
  }

  /** Why the task is of no use any more. */
  async whyOver({ dedupeKey, pull: asked }: Pick<Task, 'dedupeKey' | 'pull'>, signal: AbortSignal): Promise<string | undefined> {
    const key = dedupeKey.slice(this.name.length + 1)
    const pull = await this.#pull(key, signal)
    // Not being shown it can also be the token's fault.
    if (!pull) return undefined
    if (pull.state !== 'open') return `Pull request #${pull.number} was ${pull.merged ? 'merged' : 'closed'}`
    if (!asked || asked.byHand) return undefined
    const me = await this.#me(signal)
    if (isAsked(pull, me) || (asked.team !== undefined && pull.requested_teams?.some(({ slug }) => isSame(slug, asked.team!)))) return undefined
    return `Pull request #${pull.number} doesn't ask for your review any more. The request was withdrawn, or you reviewed it on GitHub`
  }

  /** How it asks for your review, or false when Kiln is to leave it alone. */
  #asked(repo: string, pull: Pull, me: string): Pick<ReviewedPull, 'team'> | false {
    if (this.#only && !this.#only.some((other) => isSame(other, repo))) return false
    // Kiln opens its own under your name, and a team can be asked about those.
    if (pull.draft || pull.head.ref.startsWith(BRANCH_PREFIX) || isSame(pull.user?.login ?? '', me)) return false
    if (isAsked(pull, me)) return {}
    const [owner] = repo.split('/')
    const team = pull.requested_teams?.find(({ slug }) => this.#teams.some((name) => isSame(name, slug) || isSame(name, `${owner}/${slug}`)))
    return team ? { team: team.slug } : false
  }

  /** Agents run the code, so it must come from someone who could put it into the repository anyway. */
  async #whyNotTrusted(repo: string, { user }: Pull, signal: AbortSignal): Promise<string | undefined> {
    const byHand = 'To have it reviewed anyway, hand it over by its link, under New task'
    if (!user) return `Its author's GitHub account is gone, so Kiln can't tell if they may write to the repository. ${byHand}`
    return (await mayWrite(this.#github, repo, user.login, signal, this.#known)) ? undefined : `${user.login} opened it, and can't write to ${repo}. ${byHand}`
  }

  #pull(key: string, signal: AbortSignal): Promise<Pull | undefined> {
    const [repo, number] = key.split('#') as [string, string]
    return orNone(this.#github.ask<Pull>(`/repos/${repo}/pulls/${number}`, signal, { known: this.#known }))
  }

  /** Your name on GitHub. Asked each time, because the login can change while Kiln runs. The same answer is free. */
  async #me(signal: AbortSignal): Promise<string> {
    return (await this.#github.ask<{ login: string }>('/user', signal, { known: this.#known })).login
  }
}

/** `https://github.com/owner/repo/pull/12`, also with more behind it, is `owner/repo#12`. Undefined for anything else. */
export function pullKeyIn(link: string, web = 'https://github.com'): string | undefined {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return undefined
  }
  const [, repo, number] = /^\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,15})(?:\/|$)/.exec(url.pathname) ?? []
  return url.host === new URL(web).host && number !== undefined ? `${repo}#${number}` : undefined
}

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const isAsked = ({ requested_reviewers: asked }: Pull, me: string) => asked?.some(({ login }) => isSame(login, me)) ?? false

const toItem = (repo: string, { number, title, html_url: url, updated_at: changedAt }: Pull): ReadyItem => ({ key: `${repo}#${number}`, title, url, changedAt })

const toSourceItem = (repo: string, pull: Pull, how: Pick<ReviewedPull, 'team' | 'byHand'>): SourceItem => ({
  ...toItem(repo, pull),
  repo,
  text: pull.body ?? '',
  blockedBy: [],
  pull: { number: pull.number, author: pull.user?.login ?? 'ghost', into: pull.base.ref, ...how },
})
