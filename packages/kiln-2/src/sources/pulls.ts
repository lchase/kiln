import { type Answers, type GitHubApi, orNone, RefusedError } from '../github.js'
import type { ReviewedPull } from '../task.js'
import type { ReadyItem, ReadyList, SourceItem } from './source.js'

/** The parts of GitHub's pull request that Kiln uses. */
export interface Pull {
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
  user: { login: string; type?: string } | null
  head: { ref: string; sha: string }
  base: { ref: string }
  requested_reviewers?: { login: string }[] | null
  requested_teams?: { slug: string }[] | null
}

/** The open pull requests in these repositories that Kiln is to take in, oldest first. */
export async function listPulls(github: GitHubApi, repositories: string[], isWanted: (repo: string, pull: Pull) => boolean, signal: AbortSignal, known: Answers): Promise<ReadyList> {
  const found: (ReadyItem & { createdAt: string })[] = []
  const problems: string[] = []
  for (const repo of repositories) {
    try {
      for (const pull of await github.askAll<Pull>(`/repos/${repo}/pulls?state=open`, signal, known)) {
        if (isWanted(repo, pull)) found.push({ ...toItem(repo, pull), createdAt: pull.created_at })
      }
    } catch (err) {
      if (!(err instanceof RefusedError)) throw err
      problems.push(err.status === 404 ? `GitHub shows no repository ${repo}. Check its name, and that your GitHub token may read it.` : `${repo}: ${err.message}`)
    }
  }
  found.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return { items: found.map(({ createdAt: _, ...item }) => item), problems }
}

/** One by its key, `owner/repo#12`. Undefined when GitHub doesn't show it. */
export function readPull(github: GitHubApi, key: string, signal: AbortSignal, known: Answers): Promise<Pull | undefined> {
  const [repo, number] = key.split('#') as [string, string]
  return orNone(github.ask<Pull>(`/repos/${repo}/pulls/${number}`, signal, { known }))
}

/** Why there is nothing left to do for it. */
export const whyEnded = ({ number, state, merged }: Pull) => (state === 'open' ? undefined : `Pull request #${number} was ${merged ? 'merged' : 'closed'}`)

export const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const toItem = (repo: string, { number, title, html_url: url, updated_at: changedAt }: Pull): ReadyItem => ({ key: `${repo}#${number}`, title, url, changedAt })

export const toSourceItem = (repo: string, pull: Pull, how: Pick<ReviewedPull, 'team' | 'byHand' | 'isUpdate'>): SourceItem => ({
  ...toItem(repo, pull),
  repo,
  text: pull.body ?? '',
  blockedBy: [],
  pull: { number: pull.number, author: pull.user?.login ?? 'ghost', into: pull.base.ref, ...how },
})
