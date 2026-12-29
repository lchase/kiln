import { RefusedError, type GitHubApi } from '../github.js'
import { type EarlierComment, type EarlierReview, type HistoryEntry, type Task } from '../task.js'
import { readThreads } from './comments.js'

interface Said {
  id: number
  user: { login: string } | null
  body: string | null
  html_url: string
}

interface Review extends Said {
  state: string
  commit_id: string | null
  submitted_at?: string
}

interface LineComment extends Said {
  path: string
  line: number | null
  original_line?: number | null
  in_reply_to_id?: number
}

/** What you said about the pull request before, on GitHub yourself or through Kiln. Both are under your login. `leadsTo` says
 * whether the code that is there now still has a commit. */
export async function readEarlier(github: GitHubApi, { repo, pull }: Task, history: HistoryEntry[], leadsTo: (commit: string) => Promise<boolean>, signal: AbortSignal): Promise<EarlierReview> {
  const target = `/repos/${repo}/pulls/${pull!.number}`
  const { login } = await github.ask<{ login: string }>('/user', signal)
  const isYours = ({ user }: Said) => user?.login.toLowerCase() === login.toLowerCase()
  // One that you haven't sent off yet is only for you.
  const reviews = (await github.askAll<Review>(`${target}/reviews?`, signal)).filter((review) => isYours(review) && review.state !== 'PENDING')
  const onLines = await github.askAll<LineComment>(`${target}/comments?sort=created`, signal)
  const others = (await github.askAll<Said>(`/repos/${repo}/issues/${pull!.number}/comments?sort=created`, signal)).filter(isYours)
  const yours = onLines.filter((comment) => isYours(comment) && comment.in_reply_to_id === undefined)
  const resolved = yours.length > 0 ? await readResolved(github, repo, pull!.number, signal) : new Set<number>()

  const comments = yours.map(({ id, path: file, line, original_line, body, html_url: url }): EarlierComment => ({
    id, file, line: line ?? original_line ?? undefined, text: wordsOf(body), url,
    ...(line === null ? { isOutdated: true } : {}),
    ...(resolved.has(id) ? { isResolved: true } : {}),
    replies: onLines.filter((reply) => reply.in_reply_to_id === id).map(({ user, body: said }) => ({ by: user?.login ?? 'ghost', text: wordsOf(said) })),
  }))
  const looks = [
    ...reviews.flatMap(({ commit_id: commit, submitted_at: at }) => (commit && at ? [{ commit, at }] : [])),
    ...decided(history),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const last = looks.at(-1)
  return {
    ...(last ? { commit: last.commit } : {}),
    ...(last && !(await leadsTo(last.commit)) ? { isRewritten: true } : {}),
    comments,
    notes: [...reviews, ...others].map(({ body }) => wordsOf(body)).filter(Boolean),
  }
}

/** What Kiln read each time, when you decided about it. */
function decided(history: HistoryEntry[]): { commit: string; at: string }[] {
  let commit: string | undefined
  return history.flatMap((entry) => {
    if (entry.type === 'pull_request.fetched') commit = entry.commit
    return entry.type === 'approval.answered' && entry.answer === 'approve' && commit ? [{ commit, at: entry.at }] : []
  })
}

/** Knowing which ones are resolved helps, but nothing depends on it. */
async function readResolved(github: GitHubApi, repo: string, pull: number, signal: AbortSignal): Promise<Set<number>> {
  try {
    return new Set((await readThreads(github, repo, pull, signal)).flatMap(({ isResolved, comment }) => (isResolved ? [comment] : [])))
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    return new Set()
  }
}

/** Without what Kiln adds for GitHub. */
const wordsOf = (body: string | null) => (body ?? '').replaceAll(/<!--[\s\S]*?-->/g, '').replace(FROM_KILN, '').trim()

export const FROM_KILN = '_This review comes from Kiln. The person whose login it uses has read it and agreed to it._'
