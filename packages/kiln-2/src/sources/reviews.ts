import { type Answers, type GitHubApi, mayWrite } from '../github.js'
import { BRANCH_PREFIX } from '../settings.js'
import type { ReviewedPull, Task } from '../task.js'
import { isSame, listPulls, type Pull, readPull, toSourceItem, whyEnded } from './pulls.js'
import type { ReadyList, Since, Source, SourceItem } from './source.js'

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
    return listPulls(this.#github, repositories, (repo, pull) => this.#asked(repo, pull, me) !== false, signal, this.#known)
  }

  async read(key: string, signal: AbortSignal): Promise<SourceItem | undefined> {
    const [repo] = key.split('#') as [string]
    const pull = await readPull(this.#github, key, signal, this.#known)
    const asked = pull?.state === 'open' && this.#asked(repo, pull, await this.#me(signal))
    if (!pull || !asked) return undefined
    const item = toSourceItem(repo, pull, asked)
    const skip = await this.#whyNotTrusted(repo, pull, signal)
    return skip ? { ...item, skip } : item
  }

  /** GitHub takes the request away once you reviewed, but not when Kiln posted nothing. So only one that was made later counts. */
  async isAskedAgain(key: string, { at: since }: Since, signal: AbortSignal): Promise<boolean> {
    const [repo, number] = key.split('#') as [string, string]
    const me = await this.#me(signal)
    const [owner] = repo.split('/')
    const events = await this.#github.askAll<RequestEvent>(`/repos/${repo}/issues/${number}/events?`, signal, this.#known)
    return events.some(
      ({ event, created_at: when, requested_reviewer: person, requested_team: team }) =>
        event === 'review_requested' && Date.parse(when) > Date.parse(since) &&
        (isSame(person?.login ?? '', me) || (team != null && this.#teams.some((name) => isSame(name, team.slug) || isSame(name, `${owner}/${team.slug}`)))),
    )
  }

  async blockersOf(): Promise<[]> {
    return []
  }

  /** One that you hand over yourself, so it can be anyone's, and a draft. Throws when there is nothing to review. */
  async readByHand(key: string, signal: AbortSignal): Promise<SourceItem> {
    const [repo, number] = key.split('#') as [string, string]
    const pull = await readPull(this.#github, key, signal, this.#known)
    if (!pull) throw new Error(`GitHub shows no pull request #${number} in ${repo}. Check the link, and that your GitHub token may read it`)
    if (pull.state !== 'open') throw new Error(`Pull request #${number} is already ${pull.merged ? 'merged' : 'closed'}`)
    return toSourceItem(repo, pull, { byHand: true })
  }

  /** Why the task is of no use any more. */
  async whyOver({ dedupeKey, pull: asked }: Pick<Task, 'dedupeKey' | 'pull'>, signal: AbortSignal): Promise<string | undefined> {
    const key = dedupeKey.slice(this.name.length + 1)
    const pull = await readPull(this.#github, key, signal, this.#known)
    // Not being shown it can also be the token's fault.
    if (!pull) return undefined
    const ended = whyEnded(pull)
    if (ended) return ended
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

const isAsked = ({ requested_reviewers: asked }: Pull, me: string) => asked?.some(({ login }) => isSame(login, me)) ?? false
