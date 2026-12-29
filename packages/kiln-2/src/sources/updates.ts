import type { Answers, GitHubApi } from '../github.js'
import { BRANCH_PREFIX } from '../settings.js'
import { isSame, listPulls, type Pull, readPull, toSourceItem, whyEnded } from './pulls.js'
import type { ReadyList, Since, Source, SourceItem } from './source.js'

const BOT = '[bot]'

export interface UpdateOptions {
  /** Only looks in these, by `owner/name`. */
  only?: string[]
  /** Who opens them, such as `dependabot[bot]`. */
  authors: string[]
  github: GitHubApi
}

/** Open pull requests of the bots that you name, such as those that update a dependency. */
export class DependencyUpdates implements Source {
  readonly name = 'update'
  readonly title = 'Dependency updates'
  readonly ready: string
  /** Results for commits that are gone help nobody. */
  readonly replaces = true
  readonly #only?: string[]
  readonly #authors: string[]
  readonly #github: GitHubApi
  /** What GitHub said before. Asking again is free while nothing changed. */
  readonly #known: Answers = new Map()

  constructor({ only, authors, github }: UpdateOptions) {
    this.#only = only
    this.#authors = authors
    this.#github = github
    this.ready = `Open pull requests${only ? ` in ${only.join(' and ')}` : ''} by ${authors.join(' or ')}`
  }

  list(repositories: string[], signal: AbortSignal): Promise<ReadyList> {
    return listPulls(this.#github, repositories.filter((repo) => this.#looksIn(repo)), (_, pull) => this.#isWanted(pull), signal, this.#known)
  }

  async read(key: string, signal: AbortSignal): Promise<SourceItem | undefined> {
    const [repo] = key.split('#') as [string]
    const pull = await readPull(this.#github, key, signal, this.#known)
    return pull?.state === 'open' && this.#looksIn(repo) && this.#isWanted(pull) ? toSourceItem(repo, pull, { isUpdate: true }) : undefined
  }

  async blockersOf(): Promise<[]> {
    return []
  }

  /** The bot added commits, or put its change on a newer main branch. */
  async isAskedAgain(key: string, { commit }: Since, signal: AbortSignal): Promise<boolean> {
    const pull = await readPull(this.#github, key, signal, this.#known)
    return pull?.state === 'open' && commit !== undefined && pull.head.sha !== commit
  }

  async whyOver(key: string, signal: AbortSignal): Promise<string | undefined> {
    // Not being shown it can also be the token's fault.
    const pull = await readPull(this.#github, key, signal, this.#known)
    return pull && whyEnded(pull)
  }

  #looksIn(repo: string): boolean {
    return this.#only?.some((other) => isSame(other, repo)) ?? true
  }

  #isWanted({ user, draft, head }: Pull): boolean {
    if (!user || draft || head.ref.startsWith(BRANCH_PREFIX)) return false
    // A person can have the name of a bot without the ending.
    return this.#authors.some((name) => isSame(name, user.login) || (user.type === 'Bot' && isSame(`${name}${BOT}`, user.login)))
  }
}
