import { type GitHubApi, orNone, RefusedError } from '../github.js'
import type { Reply } from '../open-pull-request.js'
import { valuesAt } from '../factory/checks.js'
import type { AnsweredComments } from '../factory/types.js'
import type { CommentAnswer, HistoryEntry } from '../task.js'
import { calm } from './description.js'

/** Copilot reviews under one name and comments on lines under another. */
const OTHER_NAMES: Record<string, string[]> = { copilot: ['copilot-pull-request-reviewer'] }
const plainName = (login: string) => login.toLowerCase().replace(/\[bot\]$/, '')

/** Whether the factory has Kiln answer this account. Never a person, whatever their name is. */
export function isAnswered({ from }: AnsweredComments, user: { login: string; type: string } | null): boolean {
  if (user?.type !== 'Bot') return false
  const names = from.map(plainName).flatMap((name) => [name, ...(OTHER_NAMES[name] ?? [])])
  return names.includes(plainName(user.login))
}

type Entries = { comment?: unknown; fixed?: unknown; reply?: unknown }[]
const entriesIn = ({ answers: { output, path } }: AnsweredComments, given: Record<string, unknown>) => valuesAt(given[output], path) as Entries

/** What is wrong with a stage's answers to the comments of its round, in words for its agent. */
export function wrongAnswers(comments: AnsweredComments, given: Record<string, unknown>, wanted: number[], hasChanged: boolean): string[] {
  const entries = entriesIn(comments, given)
  const { text } = comments.answers
  const ids = entries.map(({ comment }) => String(comment))
  return [
    ...wanted.filter((id) => !ids.includes(String(id))).map((id) => `${text} leaves out comment ${id}.`),
    ...ids.filter((id) => !wanted.includes(Number(id))).map((id) => `${text} has comment ${id}, which this round isn't about.`),
    ...new Set(ids.filter((id, index) => ids.indexOf(id) !== index).map((id) => `${text} has more than one entry for comment ${id}.`)),
    ...entries.filter(({ reply }) => String(reply ?? '').trim() === '').map(({ comment }) => `${text} has no reply to comment ${String(comment)}.`),
    ...(!hasChanged && entries.some(({ fixed }) => fixed === true) ? [`${text} says that a comment is fixed, but this round has changed no file.`] : []),
  ]
}

/** The newest answers that a round gave. */
export function answersOf(comments: AnsweredComments, history: HistoryEntry[], round: number): CommentAnswer[] {
  const given = history.findLast((entry) => entry.type === 'visit.finished' && entry.visit.startsWith(`round#${round}/`) && comments.answers.output in entry.output)
  if (given?.type !== 'visit.finished') return []
  return entriesIn(comments, given.output).map(({ comment, fixed, reply }) => ({ comment: Number(comment), fixed: fixed === true, reply: String(reply) }))
}

/** Tells Kiln's own reply from others, also when it stopped before it could note that it had replied. */
const markOf = (comment: number) => `<!-- kiln2: answer to ${comment} -->`

/** Whether Kiln wrote it, as far as its hidden mark says. */
export const isOfKiln = (body: string | null) => body?.includes('<!-- kiln2: answer to ') === true

/** How much of a comment is quoted above its answer. */
const QUOTE_CHARS = 200

/** The reply as it goes out. It is posted as you, so it says where it comes from. */
export function replyText({ comment, fixed, reply, commit, isRepeat, quote }: Reply): string {
  const answer = `${fixed ? `Fixed in ${commit}. ` : ''}${calm(reply.trim())}`
  const start = quote?.replace(/\s+/g, ' ').trim() ?? ''
  const quoted = start && `> ${calm(start.length > QUOTE_CHARS ? `${start.slice(0, QUOTE_CHARS)}…` : start)}\n\n`
  return `${quoted}${isRepeat ? `The same was said before, and this was the answer: ${answer}` : answer}\n\n_This reply comes from Kiln, not from a person._\n${markOf(comment)}`
}

export interface GitHubThread {
  id: string
  isResolved: boolean
  /** Its first comment. */
  comment: number
}

const THREADS = `query($owner: String!, $name: String!, $pull: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $pull) {
      reviewThreads(first: 100, after: $after) {
        nodes { id isResolved comments(first: 1) { nodes { fullDatabaseId } } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`
const RESOLVE = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }'

interface ThreadPage {
  nodes: { id: string; isResolved: boolean; comments: { nodes: { fullDatabaseId: string | number | null }[] } }[]
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
}

interface ThreadsAnswer {
  repository: { pullRequest: { reviewThreads: ThreadPage } | null } | null
}

/** Every thread on a line. Only GraphQL knows which ones are resolved. */
export async function readThreads(github: GitHubApi, repo: string, pull: number, signal: AbortSignal): Promise<GitHubThread[]> {
  const [owner, name] = repo.split('/')
  const threads: GitHubThread[] = []
  for (let after: string | null = null; ; ) {
    const answer: ThreadsAnswer = await github.askGraph<ThreadsAnswer>(THREADS, { owner, name, pull, after }, signal)
    const page: ThreadPage | undefined = answer.repository?.pullRequest?.reviewThreads
    if (!page) return threads
    threads.push(...page.nodes.map(({ id, isResolved, comments }) => ({ id, isResolved, comment: Number(comments.nodes[0]?.fullDatabaseId) })))
    if (!page.pageInfo.hasNextPage) return threads
    after = page.pageInfo.endCursor
  }
}

/** Which of these comments already have Kiln's reply. */
export async function readReplied(github: GitHubApi, repo: string, pull: number, replies: Reply[], signal: AbortSignal): Promise<Set<number>> {
  type Said = { body: string | null }
  const onLines = await github.askAll<Said>(`/repos/${repo}/pulls/${pull}/comments?sort=created`, signal)
  const others = replies.some(({ quote }) => quote !== undefined) ? await github.askAll<Said>(`/repos/${repo}/issues/${pull}/comments?sort=created`, signal) : []
  return new Set(replies.flatMap(({ comment, quote }) => ((quote === undefined ? onLines : others).some(({ body }) => body?.includes(markOf(comment))) ? [comment] : [])))
}

/** Replies in the comment's thread, and marks it as resolved unless it is a person's. It can be done again after a stop, and then says nothing twice. */
export async function sendReply(github: GitHubApi, repo: string, pull: number, reply: Reply, threads: GitHubThread[], replied: Set<number>): Promise<void> {
  // GitHub has no threads for what is about the pull request as a whole.
  const target = reply.quote === undefined ? `/repos/${repo}/pulls/${pull}/comments/${reply.comment}/replies` : `/repos/${repo}/issues/${pull}/comments`
  // Not stopped halfway, because then nobody would know whether it is there.
  const whole = new AbortController().signal
  try {
    if (!replied.has(reply.comment)) {
      const posted = await orNone(github.ask(target, whole, { method: 'POST', body: { body: replyText(reply) } }))
      // The comment was deleted.
      if (!posted) return
    }
    if (reply.toPerson) return
    const thread = threads.find(({ comment }) => comment === reply.comment)
    if (thread && !thread.isResolved) await github.askGraph(RESOLVE, { id: thread.id }, whole)
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    throw new Error(`Kiln couldn't answer a comment. ${err.message.replace(/\.$/, '')}. Your GitHub token needs write access to contents and pull requests.`)
  }
}
