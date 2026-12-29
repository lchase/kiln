import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { SourceDownError } from './sources/source.js'

const TIMEOUT_MS = 20_000
/** For a whole log. */
const LONG_TIMEOUT_MS = 60_000
/** The most that GitHub puts on one page. */
const PAGE = 100
const GRAPHQL = '/graphql'
/** It resets every hour, and doesn't say here when. */
const LIMIT_WAIT_MS = 10 * 60_000

/** GitHub answered, but not with what Kiln asked for. */
export class RefusedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface GitHubAccess {
  api?: string
  /** Where its repositories are. */
  web?: string
  token?: () => Promise<string | undefined>
}

const TOKEN_NAMES = ['GH_TOKEN', 'GITHUB_TOKEN']

/** What GitHub answered before, by address. */
export type Answers = Map<string, { etag: string; body: unknown }>

interface Question {
  method?: string
  body?: object
  /** Asks only for what is new since these answers. GitHub doesn't count a question whose answer is still the same. */
  known?: Answers
}

/** The environment for anything that agents come near. */
export const withoutTokens = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !TOKEN_NAMES.includes(name)))

/** What GitHub ends the names of bots with. No person can have such a name. */
export const BOT = '[bot]'

/** Kiln's own access to GitHub. Agents never get it. */
export class GitHubApi {
  readonly web: string
  readonly #api: string
  readonly #findToken: () => Promise<string | undefined>
  #token: string | undefined
  /** Until when to go easy, because little of GitHub's limit is left. */
  #lowUntil = 0

  constructor({ api = 'https://api.github.com', web = 'https://github.com', token = findToken }: GitHubAccess = {}) {
    this.web = web
    this.#api = api
    this.#findToken = token
  }

  async token(): Promise<string> {
    this.#token ??= await this.#findToken()
    if (this.#token) return this.#token
    throw new SourceDownError('Kiln has no access to GitHub. Run "gh auth login", or start Kiln with GITHUB_TOKEN set.')
  }

  /** Less than a fifth of what GitHub answers in an hour is left. */
  get isRunningLow(): boolean {
    return this.#lowUntil > Date.now()
  }

  /** Throws `RefusedError` when GitHub says no, and `SourceDownError` when it can't be used at all. */
  async ask<T>(target: string, signal: AbortSignal, { method = 'GET', body: sent, known }: Question = {}): Promise<T> {
    const token = await this.token()
    const before = known?.get(target)
    let res: Response
    let body: unknown
    try {
      res = await fetch(this.#api + target, {
        method,
        ...(sent ? { body: JSON.stringify(sent) } : {}),
        headers: {
          ...this.#headers(token),
          ...(before ? { 'if-none-match': before.etag } : {}),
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
    // GraphQL has a limit of its own.
    if (target !== GRAPHQL) this.#noteLimit(res.headers)
    if (before && res.status === 304) return before.body as T
    if (res.ok) {
      const etag = res.headers.get('etag')
      if (etag) known?.set(target, { etag, body })
      return body as T
    }
    throw this.#refusal(res, body)
  }

  /** For what only GitHub's GraphQL interface can do. It answers 200 also when it refuses. */
  async askGraph<T>(query: string, variables: object, signal: AbortSignal): Promise<T> {
    const { data, errors = [] } = await this.ask<{ data?: T; errors?: { type?: string; message: string }[] }>(GRAPHQL, signal, { method: 'POST', body: { query, variables } })
    if (errors.some(({ type }) => type === 'RATE_LIMITED')) throw new SourceDownError('GitHub takes no more requests for now, because its limit is used up.', new Date(Date.now() + LIMIT_WAIT_MS))
    if (errors.length > 0 || !data) throw new RefusedError(422, `GitHub refused: ${errors.map(({ message }) => message).join('. ') || 'it gave no answer'}`)
    return data
  }

  /** The end of a text, such as a log, which can be far too long to keep. */
  async askEnd(target: string, signal: AbortSignal, length: number): Promise<string> {
    const token = await this.token()
    const stop = AbortSignal.any([signal, AbortSignal.timeout(LONG_TIMEOUT_MS)])
    let res: Response
    let end = Buffer.alloc(0)
    try {
      // GitHub sends on to where the text is kept, and the token doesn't go along.
      res = await fetch(this.#api + target, { headers: this.#headers(token), signal: stop })
      for await (const chunk of res.body ?? []) {
        end = Buffer.concat([end, chunk as Uint8Array])
        // Not on every chunk, because each cut copies what is left.
        if (end.length > 2 * length) end = end.subarray(-length)
      }
    } catch {
      signal.throwIfAborted()
      throw new SourceDownError("GitHub can't be reached. Check your connection, or https://www.githubstatus.com.")
    }
    if (!res.ok) throw this.#refusal(res)
    return end.subarray(-length).toString('utf8')
  }

  #refusal(res: Response, body?: unknown): Error {
    if (res.status === 401) {
      // Look for a new one next time.
      this.#token = undefined
      return new SourceDownError('GitHub refused your credentials. They may have expired. Run "gh auth login", or start Kiln with a new GITHUB_TOKEN.')
    }
    if (res.status >= 500) return new SourceDownError(`GitHub has a problem of its own (it answered ${res.status}).`)
    const retryAt = limitEnds(res)
    if (retryAt) return new SourceDownError('GitHub takes no more requests for now, because its limit is used up.', retryAt)
    const { message, errors = [] } = (body ?? {}) as { message?: string; errors?: { message?: string }[] }
    // The first is often only "Validation Failed".
    const why = [message, ...errors.map((error) => error.message)].filter(Boolean).join('. ')
    return new RefusedError(res.status, `GitHub answered ${res.status}${why ? `: ${why}` : ''}`)
  }

  #headers(token: string): Record<string, string> {
    return { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'kiln2', 'x-github-api-version': '2022-11-28' }
  }

  /** Every page of a list. `target` has a query already. */
  async askAll<T>(target: string, signal: AbortSignal, known?: Answers): Promise<T[]> {
    const all: T[] = []
    for (let page = 1; ; page++) {
      const more = await this.ask<T[]>(`${target}&per_page=${PAGE}&page=${page}`, signal, { known })
      all.push(...more)
      if (more.length < PAGE) return all
    }
  }

  #noteLimit(headers: Headers): void {
    const [limit, left, reset] = ['limit', 'remaining', 'reset'].map((name) => Number(headers.get(`x-ratelimit-${name}`)))
    if (limit && reset) this.#lowUntil = left! < limit / 5 ? reset * 1000 : 0
  }
}

/** Undefined when GitHub doesn't have it, or no longer. */
export async function orNone<T>(answer: Promise<T>): Promise<T | undefined> {
  try {
    return await answer
  } catch (err) {
    // 410: the issue was deleted.
    if (err instanceof RefusedError && (err.status === 404 || err.status === 410)) return undefined
    throw err
  }
}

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
  const fromEnv = TOKEN_NAMES.map((name) => process.env[name]).find(Boolean)
  if (fromEnv) return fromEnv
  try {
    const { stdout } = await promisify(execFile)('gh', ['auth', 'token'])
    return stdout.trim() || undefined
  } catch {
    // Not installed, or not signed in.
    return undefined
  }
}

const CAN_WRITE = new Set(['admin', 'write'])

/** Whether this account may write to the repository. */
export async function mayWrite(github: GitHubApi, repo: string, login: string, signal: AbortSignal, known?: Answers): Promise<boolean> {
  const answer = await orNone(github.ask<{ permission: string }>(`/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, signal, { known }))
  return CAN_WRITE.has(answer?.permission ?? 'none')
}
