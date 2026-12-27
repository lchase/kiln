// What an open pull request still needs, and from whom. The page and the server both use it, so nothing here may need Node.js.
import { type CommentAnswer, isFinal, isTakenOver, lastCommit, needsYou, openRound, ownFailures, type HistoryEntry, type Task, type TaskSummary } from './task.js'

type Commented = Extract<HistoryEntry, { type: 'pull_request.commented' }>
type Reviewed = Extract<HistoryEntry, { type: 'pull_request.reviewed' }>
type Checked = Extract<HistoryEntry, { type: 'pull_request.checked' }>

/** Who has to do something before it can go on. `checks` are GitHub's own. */
export type Actor = 'you' | 'kiln' | 'checks' | 'reviewer'

export interface Turn {
  who: Actor
  /** Such as `maria asked for changes`. */
  why: string
  /** Nothing is left to do but to merge it. */
  canMerge?: true
}

/** One thing that has to be so before the pull request can be merged. */
export interface MergeStep {
  /** Missing once it is done. */
  who?: Actor
  text: string
}

/** Comments that belong together: on one line of the change, or on the pull request as a whole. */
export interface Thread {
  /** The line that it is about. Missing for the pull request as a whole. */
  file?: string
  line?: number
  /** Where it is on GitHub: its newest comment. */
  url: string
  comments: (Commented | Reviewed)[]
  /** `changed`: the pull request got a new commit since. `answered`: you or Kiln have the last word. `quiet`: nothing in it asks for an answer. `kiln`: Kiln answers it. */
  state: 'open' | 'changed' | 'answered' | 'quiet' | 'kiln' | 'resolved'
  /** The first commit after it, when it is `changed`. */
  commit?: string
}

/** Who opened the pull request on GitHub, and whether it is a draft, as of the last look. */
export function statusOf(history: HistoryEntry[]): { draft: boolean; author?: string } {
  const last = history.findLast((entry) => entry.type === 'pull_request.status' || entry.type === 'pull_request.opened')
  if (last?.type === 'pull_request.status') return { draft: last.draft, author: last.author }
  return { draft: last?.type === 'pull_request.opened' && last.draft }
}

/** The first commit that the pull request got after `position`. */
function commitAfter(history: HistoryEntry[], position: number): string | undefined {
  const next = history.find((entry) => entry.position > position && (entry.type === 'pull_request.pushed' || (entry.type === 'round.finished' && entry.result === 'pushed')))
  return next && 'commit' in next ? next.commit : undefined
}

/** Every thread. Those on lines come first, in the order they were started. */
export function threadsOf(history: HistoryEntry[]): Thread[] {
  const { author } = statusOf(history)
  const onLines = new Map<number, Commented[]>()
  const onAll: (Commented | Reviewed)[] = []
  for (const entry of history) {
    if (entry.type === 'pull_request.reviewed' && entry.text !== '') onAll.push(entry)
    if (entry.type !== 'pull_request.commented') continue
    if (entry.file === undefined) onAll.push(entry)
    // GitHub names the first comment in every reply, not the one before.
    else onLines.set(entry.replyTo ?? entry.id, [...(onLines.get(entry.replyTo ?? entry.id) ?? []), entry])
  }

  const toThread = (comments: (Commented | Reviewed)[], last: Commented | Reviewed | undefined, place: Pick<Thread, 'file' | 'line'>): Thread => {
    const url = (last ?? comments.at(-1)!).url
    if (!last) return { ...place, url, comments, state: 'quiet' }
    if (last.by === author) return { ...place, url, comments, state: 'answered' }
    const commit = commitAfter(history, last.position)
    return { ...place, url, comments, state: commit ? 'changed' : 'open', commit }
  }
  const status = history.findLast((entry) => entry.type === 'pull_request.threads')
  const resolved = new Set(status?.type === 'pull_request.threads' ? status.resolved : [])
  const replied = new Set(history.flatMap((entry) => (entry.type === 'pull_request.replied' ? [entry.comment] : [])))
  const lines = [...onLines].map(([first, comments]): Thread => {
    // A look can find several at once, and not in this order.
    comments.sort((a, b) => a.id - b.id)
    const { file, line } = comments[0]!
    const url = comments.at(-1)!.url
    if (resolved.has(first)) return { file, line, url, comments, state: 'resolved' }
    // Once a person says something in it, it is no longer only for Kiln.
    if (comments.every((entry) => entry.type === 'pull_request.commented' && entry.forKiln)) return { file, line, url, comments, state: replied.has(first) ? 'answered' : 'kiln' }
    return toThread(comments, comments.at(-1), { file, line })
  })
  // Bots only report there, such as how much the tests cover.
  const asks = onAll.filter((entry) => !entry.isBot && !(entry.type === 'pull_request.reviewed' && entry.verdict === 'approved'))
  return onAll.length > 0 ? [...lines, toThread(onAll, asks.at(-1), {})] : lines
}

export interface Reply extends CommentAnswer {
  /** What the pull request had once it was fixed. */
  commit: string
  /** It says the same as an earlier comment that was declined, so it gets the same answer. */
  isRepeat?: true
}

/** What bots said that Kiln still has to deal with: the comments for a next round, and the replies that are ready to go out. */
export function commentsForKiln(history: HistoryEntry[]): { open: Commented[]; replies: Reply[] } {
  const answers = new Map<number, Reply>()
  for (const entry of history) {
    if (entry.type !== 'round.finished' || entry.result === 'stopped') continue
    for (const answer of entry.answers ?? []) answers.set(answer.comment, { ...answer, commit: entry.commit })
  }
  const all = history.filter((entry) => entry.type === 'pull_request.commented')
  const same = new Map(all.flatMap((entry) => (answers.get(entry.id)?.fixed === false && entry.file !== undefined ? [[whatItSays(entry), answers.get(entry.id)!] as const] : [])))
  const isReplied = new Set(history.flatMap((entry) => (entry.type === 'pull_request.replied' ? [entry.comment] : [])))

  // With Kiln's reply in it, a thread is no longer `kiln`, but it may still have to be marked as resolved.
  const replies = [...answers.values()].filter(({ comment }) => !isReplied.has(comment))
  const open: Commented[] = []
  for (const { state, comments } of threadsOf(history)) {
    const [first] = comments
    if (state !== 'kiln' || first?.type !== 'pull_request.commented' || answers.has(first.id) || isReplied.has(first.id)) continue
    const before = same.get(whatItSays(first))
    if (before) replies.push({ ...before, comment: first.id, isRepeat: true })
    else open.push(first)
  }
  return { open, replies }
}

/** Copilot says the same again after a push, also when its comment was resolved. */
const whatItSays = ({ file, text }: Commented) => `${file} ${text.replace(/\s+/g, ' ').trim().toLowerCase()}`

export interface Verdict {
  by: string
  verdict: 'approved' | 'changes requested'
  url: string
  /** The pull request got a new commit since. */
  isOld: boolean
}

/** The last word of each reviewer, as far as they approved or asked for changes. */
export function verdictsOf(history: HistoryEntry[]): Verdict[] {
  const last = new Map<string, Verdict>()
  for (const entry of history) {
    if (entry.type !== 'pull_request.reviewed' || entry.verdict === 'commented') continue
    last.set(entry.by, { by: entry.by, verdict: entry.verdict, url: entry.url, isOld: commitAfter(history, entry.position) !== undefined })
  }
  return [...last.values()]
}

/** GitHub's checks on what the pull request has now. Undefined until they have all ended. */
export function checkedNow(task: Pick<Task, 'baseCommit'>, history: HistoryEntry[]): Checked | undefined {
  const last = history.findLast((entry) => entry.type === 'pull_request.checked')
  return last?.type === 'pull_request.checked' && last.commit === lastCommit(history, task) ? last : undefined
}

const count = (number: number, one: string, more = `${one}s`) => (number === 1 ? `1 ${one}` : `${number} ${more}`)
const names = (all: { by: string }[]) => all.map(({ by }) => by).join(', ')

function checksStep(task: Pick<Task, 'baseCommit'>, history: HistoryEntry[]): MergeStep {
  const checks = checkedNow(task, history)?.checks
  if (!checks) return { who: 'checks', text: "GitHub's checks haven't ended yet" }
  if (checks.length === 0) return { text: 'GitHub runs no checks on it' }
  const failed = checks.filter(({ result }) => result === 'failed')
  if (failed.length === 0) return { text: "GitHub's checks have passed" }
  const ours = ownFailures(checks)
  const shown = ours.length > 0 ? ours : failed
  const round = openRound(history)
  return {
    who: round && ours.length > 0 ? 'kiln' : 'you',
    text: `${count(shown.length, 'check')} failed${ours.length === 0 ? ', on the main branch too' : ''}: ${shown.map(({ name }) => name).join(', ')}`,
  }
}

function reviewStep(history: HistoryEntry[]): MergeStep {
  const verdicts = verdictsOf(history)
  const against = verdicts.filter(({ verdict }) => verdict === 'changes requested')
  const open = against.filter(({ isOld }) => !isOld)
  if (open.length > 0) return { who: 'you', text: `${names(open)} asked for changes` }
  if (against.length > 0) return { who: 'reviewer', text: `${names(against)} asked for changes, and hasn't looked again since` }
  const approved = verdicts.filter(({ verdict }) => verdict === 'approved')
  return approved.length > 0 ? { text: `${names(approved)} approved it` } : { who: 'reviewer', text: 'Nobody has approved it yet' }
}

const IS_DRAFT = 'It is still a draft'

/** What has to be so before it can be merged, in the order to look at it. */
export function stepsToMerge(task: Pick<Task, 'baseCommit'>, history: HistoryEntry[]): MergeStep[] {
  const steps = [checksStep(task, history)]
  const threads = threadsOf(history)
  const open = threads.filter(({ state }) => state === 'open').length
  const review = reviewStep(history)
  const ofKiln = threads.filter(({ state }) => state === 'kiln').length
  if (ofKiln > 0) steps.push({ who: 'kiln', text: `${count(ofKiln, 'comment waits', 'comments wait')} for Kiln to answer` })
  const answers: MergeStep[] = open === 0 && (ofKiln > 0 || threads.length === 0) ? [] : [open > 0 ? { who: 'you', text: `${count(open, 'thread waits', 'threads wait')} for an answer` } : { text: 'No thread waits for an answer' }]
  const draft: MergeStep = statusOf(history).draft ? { who: 'you', text: IS_DRAFT } : { text: 'It is ready for review' }
  // Nobody is asked to review a draft.
  return [...steps, ...answers, ...(review.who === 'you' ? [review, draft] : [draft, review])]
}

/** Who has to act next on the task's pull request. Undefined while there is none, or when it is over. */
export function turnOf(task: Task, history: HistoryEntry[]): Turn | undefined {
  if (!task.pullRequest || isFinal(task.state)) return undefined
  if (isReadyAsked(task, history)) return { who: 'you', why: READY_QUESTION }
  if (needsYou(task.state)) return { who: 'you', why: task.state === 'waiting' ? 'Kiln waits for your answer' : 'Kiln needs your help' }
  if (task.state !== 'in_review') {
    const round = openRound(history)
    return { who: 'kiln', why: round ? `Kiln works on round ${round.round}` : 'Kiln works on it' }
  }
  if (isTakenOver(history)) return { who: 'you', why: 'You took it over' }
  const next = stepsToMerge(task, history).find(({ who }) => who !== undefined)
  return next?.who ? { who: next.who, why: next.text } : { who: 'you', why: 'It is approved and its checks have passed, so you can merge it', canMerge: true }
}

/** Whether the task needs you now: for an answer, for help, or to merge its pull request. */
export const isForYou = ({ state, turn }: Pick<TaskSummary, 'state' | 'turn'>): boolean => needsYou(state) || turn?.canMerge === true

export const READY_QUESTION = 'Is this pull request ready for review?'

/** Whether the task waits for you to say that its draft is ready. */
export function isReadyAsked({ state }: Pick<Task, 'state'>, history: HistoryEntry[]): boolean {
  const last = history.findLast(({ type }) => type === 'pull_request.ready_asked' || type === 'pull_request.ready_answered' || type === 'round.started')
  return state === 'waiting' && last?.type === 'pull_request.ready_asked'
}

/** Whether being a draft is what stands in the way now: the checks have passed, and no comment waits for an answer. */
export function canBeReady(task: Pick<Task, 'baseCommit'>, history: HistoryEntry[]): boolean {
  return !openRound(history) && !isTakenOver(history) && stepsToMerge(task, history).find(({ who }) => who !== undefined)?.text === IS_DRAFT
}
