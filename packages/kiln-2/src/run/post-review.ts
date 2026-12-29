import { type GitHubApi, RefusedError } from '../github.js'
import type { PostedReview, PullNews, ReviewComment, Task } from '../task.js'
import { calm } from './description.js'

/** The parts of GitHub's review that Kiln uses. */
interface Review {
  id: number
  html_url: string
  body: string | null
  commit_id: string | null
}

export interface ReviewToPost {
  opening: string
  comments: ReviewComment[]
  /** The one that was read. The lines are those of this commit. */
  commit: string
}

/** Tells Kiln's own review, also when it stopped before it could note that it had posted it. Two Kilns can have a task with the same number. */
const markOf = ({ id, createdAt }: Task, approval: string) => `<!-- kiln2: review ${id} ${createdAt} ${approval} -->`

/** What is new on the pull request since `commit`. Undefined when nothing is. */
export async function newsOf(github: GitHubApi, { repo, pull }: Task, commit: string, signal: AbortSignal): Promise<PullNews | undefined> {
  const { state, merged, head } = await github.ask<{ state: string; merged: boolean; head: { sha: string } }>(`/repos/${repo}/pulls/${pull!.number}`, signal)
  if (state !== 'open') return { commit: head.sha, ended: merged ? 'merged' : 'closed' }
  if (head.sha === commit) return undefined
  try {
    const { status, ahead_by } = await github.ask<{ status: string; ahead_by: number }>(`/repos/${repo}/compare/${commit}...${head.sha}`, signal)
    return { commit: head.sha, ...(status === 'ahead' ? { commits: ahead_by } : {}) }
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    // GitHub no longer has the old one.
    return { commit: head.sha }
  }
}

/** Posts all of it at once, as a comment that neither approves nor rejects. It can be done again after a stop, and then posts nothing twice. */
export async function postReview(github: GitHubApi, task: Task, approval: string, { opening, comments, commit }: ReviewToPost, signal: AbortSignal): Promise<PostedReview> {
  const target = `/repos/${task.repo}/pulls/${task.pull!.number}/reviews`
  const mark = markOf(task, approval)
  try {
    const there = (await github.askAll<Review>(`${target}?`, signal)).find(({ body }) => body?.includes(mark))
    const { id, html_url: url } =
      there ??
      (await github.ask<Review>(target, signal, {
        method: 'POST',
        body: {
          commit_id: commit,
          event: 'COMMENT',
          body: `${opening ? `${calm(opening)}\n\n` : ''}_This review comes from Kiln. The person whose login it uses has read it and agreed to it._\n${mark}`,
          comments: comments.map(({ file, line, text }) => ({ path: file, line, side: 'RIGHT', body: calm(text) })),
        },
      }))
    return { id, url, commit, opening, comments }
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    const hint = err.status === 403 || err.status === 404 ? ' Your GitHub token needs write access to pull requests.' : ''
    throw new Error(`Nothing was posted. ${err.message.replace(/\.$/, '')}.${hint}`)
  }
}

/** What the next look is told: your note, and what you did with the comments that are there. */
export function noteFor(note: string, drafted: ReviewComment[], kept: ReadonlyMap<number, string>): string {
  const place = ({ file, line }: ReviewComment) => `${file}:${line}`
  const dropped = drafted.filter((_, index) => !kept.has(index)).map((comment) => `- ${place(comment)}: ${comment.text}`)
  const changed = drafted.flatMap((comment, index) => {
    const text = kept.get(index)
    return text !== undefined && text !== comment.text ? [`- ${place(comment)}: ${text}`] : []
  })
  return [
    note,
    dropped.length > 0 && `These comments were dropped, so leave them out:\n${dropped.join('\n')}`,
    changed.length > 0 && `These comments were rewritten. Keep these words where they still fit:\n${changed.join('\n')}`,
  ].filter(Boolean).join('\n\n')
}
