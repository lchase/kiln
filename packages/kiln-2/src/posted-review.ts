// The review of somebody else's pull request, before Kiln posts it. The page and the server both use it, so it imports only types.
import type { HistoryEntry, PostedReview, ReviewComment, StageSummary } from './task.js'

/** Where the stage leaves the review, as fields such as `review.comments`. */
export interface PostSources {
  /** The list of comments, each with `file`, `line` and `text`, and maybe `kind`. */
  comments: string
  /** What the review begins with on GitHub. */
  opening?: string
  /** What the pull request does, only for you. */
  summary?: string
}

export interface DraftReview {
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

/** The review that went out last. */
export function postedIn(history: HistoryEntry[]): PostedReview | undefined {
  const answer = history.findLast((entry) => entry.type === 'approval.answered' && entry.posted)
  return answer?.type === 'approval.answered' ? answer.posted : undefined
}

/** What the visit `about` wrote. */
export function draftOf(history: HistoryEntry[], about: string, { comments, opening, summary }: PostSources): DraftReview {
  const visit = history.find((entry) => entry.type === 'visit.finished' && entry.visit === about)
  const output = visit?.type === 'visit.finished' ? visit.output : {}
  const textAt = (field?: string) => {
    const value = field && valueAt(output, field)
    return typeof value === 'string' ? value.trim() : ''
  }
  const list = valueAt(output, comments)
  return {
    summary: textAt(summary) || undefined,
    opening: textAt(opening),
    comments: (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).map(({ file, line, text, kind }) => ({
      file: String(file).replace(/^\.\//, ''), line: Number(line), text: String(text).trim(), ...(typeof kind === 'string' ? { kind } : {}),
    })),
  }
}

const valueAt = (output: Record<string, unknown>, field: string) =>
  field.split('.').reduce<unknown>((value, name) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined), output)
