// The review of somebody else's pull request, before Kiln posts it. The page and the server both use it, so nothing here needs Node.
import { sinceAsked } from './task.js'
import type { EarlierReview, HistoryEntry, PostedReview, ReviewComment, StageSummary } from './task.js'

/** Where the stage leaves the review, as fields such as `review.comments`. */
export interface PostSources {
  /** The list of comments, each with `file`, `line` and `text`, and maybe `kind`. */
  comments: string
  /** What the review begins with on GitHub. */
  opening?: string
  /** Which of your earlier comments were dealt with: each with `comment`, `fixed` and `why`. */
  earlier?: string
  /** What the pull request does, only for you. */
  summary?: string
}

/** Whether one of your earlier comments was dealt with. */
export interface Verdict {
  comment: number
  fixed: boolean
  why: string
}

export interface DraftReview {
  earlier: Verdict[]
  summary?: string
  opening: string
  comments: ReviewComment[]
}

/** What an approval asks to post, by its place in the workflow. Undefined when it is another kind of approval. */
export function postFor(stages: StageSummary[], approval: string): PostSources | undefined {
  const place = approval.replaceAll(/#\d+/g, '')
  const find = (inside: StageSummary[], prefix: string): PostSources | undefined => {
    for (const { name, approvals, stages: more = [] } of inside) {
      const found = approvals.find((gate) => place === `${prefix}${name}/${gate.name}`)?.post ?? find(more, `${prefix}${name}/`)
      if (found) return found
    }
    return undefined
  }
  return find(stages, '')
}

/** The review that went out, since the author last asked for one. */
export function postedIn(history: HistoryEntry[]): PostedReview | undefined {
  const answer = sinceAsked(history).findLast((entry) => entry.type === 'approval.answered' && entry.posted)
  return answer?.type === 'approval.answered' ? answer.posted : undefined
}

/** What the visit `about` wrote. */
export function draftOf(history: HistoryEntry[], about: string, { comments, opening, summary, earlier }: PostSources): DraftReview {
  const visit = history.find((entry) => entry.type === 'visit.finished' && entry.visit === about)
  const output = visit?.type === 'visit.finished' ? visit.output : {}
  const textAt = (field?: string) => {
    const value = field && valueAt(output, field)
    return typeof value === 'string' ? value.trim() : ''
  }
  const listAt = (field: string) => {
    const value = valueAt(output, field)
    return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
  }
  return {
    summary: textAt(summary) || undefined,
    opening: textAt(opening),
    earlier: earlier === undefined ? [] : listAt(earlier).map(({ comment, fixed, why }) => ({ comment: Number(comment), fixed: fixed === true, why: String(why).trim() })),
    comments: listAt(comments).map(({ file, line, text, kind }) => ({
      file: String(file).replace(/^\.\//, ''), line: Number(line), text: String(text).trim(), ...(typeof kind === 'string' ? { kind } : {}),
    })),
  }
}

const valueAt = (output: Record<string, unknown>, field: string) =>
  field.split('.').reduce<unknown>((value, name) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined), output)

/** What you said about the pull request before. Undefined until Kiln has looked. */
export function earlierReview(history: HistoryEntry[]): EarlierReview | undefined {
  const read = sinceAsked(history).findLast((entry) => entry.type === 'review.read')
  return read?.type === 'review.read' ? read.earlier : undefined
}
