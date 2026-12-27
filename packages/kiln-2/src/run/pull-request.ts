import { type GitHubApi, RefusedError } from '../github.js'
import type { HistoryEntry, Task } from '../task.js'
import { PushRefusedError, type Repositories } from './repos.js'

/** The parts of GitHub's pull request that Kiln uses. */
interface PullRequest {
  html_url: string
  draft?: boolean
  head: { sha: string }
}

export interface OpenedPullRequest {
  url: string
  draft: boolean
}

export interface PullRequestText {
  title: string
  body: string
}

const TITLE_LENGTH = 256

/** The branch's newest commit, as far as the history goes. */
export const lastCommit = (history: HistoryEntry[], { baseCommit }: Pick<Task, 'baseCommit'>) =>
  history.reduce((last, entry) => ((entry.type === 'visit.finished' || entry.type === 'main.merged' || entry.type === 'pull_request.pushed' || entry.type === 'round.finished') && entry.commit ? entry.commit : last), baseCommit)

/** Why a task that went through its whole workflow gets no pull request. Undefined when it gets one. */
export function whyNoPullRequest(task: Task, history: HistoryEntry[], source: string | undefined, web: string): string | undefined {
  const changed = history.findLastIndex((entry) => entry.type === 'visit.finished' && entry.commit)
  if (changed === -1) return 'No file was changed, so there is no pull request.'
  if (source !== undefined && !isAt(web, task.repo, source)) {
    return `There is no pull request, because config.json says that ${task.repo} comes from ${source}, which isn't GitHub.`
  }
  const isApproved = history.slice(changed).some((entry) => entry.type === 'approval.answered' && entry.answer === 'approve')
  if (!isApproved) return 'Nothing was pushed, because you approved nothing after the last change. Add an approval to the last stage that changes files.'
  return undefined
}

/** `https://github.com/me/app.git` and `git@github.com:me/app` are both `me/app` on GitHub. */
function isAt(web: string, repo: string, source: string): boolean {
  const { host } = new URL(web)
  const [, foundHost, foundRepo] = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]*@)?([^/]+?)[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(source) ?? []
  return foundHost?.toLowerCase() === host && foundRepo?.toLowerCase() === repo.toLowerCase()
}

/**
 * Pushes the commit to a branch of its own and opens a draft pull request for it. Kiln can stop anywhere in here and do
 * it all again: a pull request that has this commit is this task's, so there is never a second one.
 */
export async function openPullRequest(
  github: GitHubApi,
  repositories: Repositories,
  { repo, branch, commit, text }: { repo: string; branch: string; commit: string; text: PullRequestText },
  signal: AbortSignal,
): Promise<OpenedPullRequest> {
  const { default_branch: base } = await explain(repo, github.ask<{ default_branch: string }>(`/repos/${repo}`, signal))
  const free = await findBranch(github, repo, branch, commit, signal)
  if (typeof free !== 'string') return toOpened(free)

  const to = await pushAccess(github, repo)
  try {
    await repositories.push(repo, commit, free, to, signal)
  } catch (err) {
    throw err instanceof PushRefusedError ? new Error(whyRefused(err.message, free)) : err
  }

  signal.throwIfAborted()
  const create = (draft: boolean) =>
    // Not stopped halfway, because then nobody would know whether there is one.
    github.ask<PullRequest>(`/repos/${repo}/pulls`, new AbortController().signal, {
      method: 'POST',
      body: { ...text, title: text.title.slice(0, TITLE_LENGTH), head: free, base, draft },
    })
  const created = create(true).catch((err: unknown) => {
    // GitHub's free plan has no drafts in private repositories.
    if (err instanceof RefusedError && err.status === 422 && /draft pull requests are not supported/i.test(err.message)) return create(false)
    throw err
  })
  return toOpened(await explain(repo, created))
}

/**
 * Pushes what a round did, on top of the commit `from` that it started with. `stopped` when the pull request has
 * something else by now, or is over: nobody's commit is ever replaced. It can be done again after a stop.
 */
export async function pushRound(
  github: GitHubApi,
  repositories: Repositories,
  { repo, pull, from, commit }: { repo: string; pull: number; from: string; commit: string },
  signal: AbortSignal,
): Promise<'pushed' | 'stopped'> {
  const look = async () => {
    const { head, state } = await explain(repo, github.ask<PullRequest & { state: string; head: { ref: string } }>(`/repos/${repo}/pulls/${pull}`, signal))
    return { branch: head.ref, end: head.sha === commit ? ('pushed' as const) : state !== 'open' || head.sha !== from ? ('stopped' as const) : undefined }
  }
  const { branch, end } = await look()
  if (end) return end
  try {
    await repositories.push(repo, commit, branch, await pushAccess(github, repo), signal, from)
    return 'pushed'
  } catch (err) {
    if (!(err instanceof PushRefusedError)) throw err
    // Someone can have pushed just now.
    const now = await look()
    if (now.end) return now.end
    throw new Error(whyRefused(err.message, branch))
  }
}

async function pushAccess(github: GitHubApi, repo: string): Promise<{ url: string; header: string }> {
  const login = Buffer.from(`x-access-token:${await github.token()}`).toString('base64')
  return { url: `${github.web}/${repo}.git`, header: `Authorization: Basic ${login}` }
}

const toOpened = ({ html_url, draft }: PullRequest): OpenedPullRequest => ({ url: html_url, draft: draft ?? false })

/**
 * A pull request that already has this commit, or else the name for the branch: `kiln2/7`, or `kiln2/7-2` when another
 * Kiln used that name for its own task 7.
 */
async function findBranch(github: GitHubApi, repo: string, branch: string, commit: string, signal: AbortSignal): Promise<PullRequest | string> {
  const [owner] = repo.split('/')
  const refs = await explain(repo, github.ask<{ ref: string; object: { sha: string } }[]>(`/repos/${repo}/git/matching-refs/heads/${branch}`, signal))
  const taken = new Map(refs.map(({ ref, object }) => [ref, object.sha]))
  for (let count = 1; ; count++) {
    const name = count === 1 ? branch : `${branch}-${count}`
    const query = new URLSearchParams({ head: `${owner}:${name}`, state: 'all', per_page: '100' })
    // Also closed ones, because their branch may be gone.
    const pulls = await explain(repo, github.ask<PullRequest[]>(`/repos/${repo}/pulls?${query}`, signal))
    const own = pulls.find(({ head }) => head.sha === commit)
    if (own) return own
    const there = taken.get(`refs/heads/${name}`)
    if (there === commit || (there === undefined && pulls.length === 0)) return name
  }
}

/** Says what to do about the refusals you are likely to meet. */
async function explain<T>(repo: string, answer: Promise<T>): Promise<T> {
  try {
    return await answer
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    if (err.status === 404) throw new Error(`GitHub shows no repository ${repo}. Check its name, and that your GitHub token may read it.`)
    const hint = err.status === 403 ? ' Your GitHub token needs write access to contents and pull requests.' : ''
    throw new Error(`The pull request couldn't be opened. ${err.message.replace(/\.$/, '')}.${hint}`)
  }
}

/** Git's words without the decoration, and what to do about the refusals you are likely to meet. */
function whyRefused(message: string, branch: string): string {
  const lines = message.replace(/^git push failed: /, '').split('\n').map((line) => line.replace(/^(?:remote|fatal|error):\s*/, '').trim())
  const words = lines.filter((line) => /\w/.test(line)).map((line) => (/[.:!?]$/.test(line) ? line : `${line}.`)).join(' ')
  const hint = /without `?workflows?`? (?:scope|permission)/.test(message)
    ? ' Your GitHub token may not change workflow files. Run "gh auth refresh -s workflow", or use a token that may.'
    : /\b403\b|Permission to .* denied|Authentication failed|could not read Username/.test(message)
      ? ' Your GitHub token needs write access to contents and pull requests.'
      : ''
  return `The branch ${branch} couldn't be pushed. ${words}${hint}`
}
