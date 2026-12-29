// What an open pull request still needs, and from whom. The page and the server both use it, so nothing here may need Node.js.
import { type CommentAnswer, isFinal, isTakenOver, lastCommit, needsYou, openRound, ownFailures, pullRequestChecks, type HistoryEntry, type PullRequestCheck, type Task, type TaskSummary } from './task.js'

type Commented = Extract<HistoryEntry, { type: 'pull_request.commented' }>
type Reviewed = Extract<HistoryEntry, { type: 'pull_request.reviewed' }>
type Said = Commented | Reviewed
type Checked = Extract<HistoryEntry, { type: 'pull_request.checked' }>

/** Who has to do something before it can go on. `checks` are GitHub's own. */
export type Actor = 'you' | 'kiln' | 'checks' | 'reviewer'

export interface Turn {
  who: Actor
  /** Such as `maria asked for changes`. */
  why: string
  /** Nothing is left to do but to merge it. */
  canMerge?: true
  /** A reviewer didn't leave it at Kiln's answer. */
  hasReturned?: true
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
  comments: Said[]
  /** `changed`: the pull request got a new commit since. `answered`: you or Kiln have the last word. `quiet`: nothing in it asks for an answer. `kiln`: Kiln deals with it. */
  state: 'open' | 'changed' | 'answered' | 'quiet' | 'kiln' | 'resolved'
  /** The first commit after it, when it is `changed`. */
  commit?: string
  /** What a round still has to work on. */
  forKiln?: Said[]
  /** The reviewer wrote again after Kiln's answer. Kiln doesn't argue, so it is yours. */
  hasReturned?: true
}

/** Who opened the pull request on GitHub, whether it is a draft, and how it stands to the main branch, as of the last look. */
export function statusOf(history: HistoryEntry[]): { draft: boolean; author?: string; conflicts?: true; behind?: 'kiln' | 'you' } {
  const last = history.findLast((entry) => entry.type === 'pull_request.status' || entry.type === 'pull_request.opened')
  if (last?.type === 'pull_request.status') {
    const { draft, author, conflicts, behind } = last
    // How it stands to the main branch was about the commit of then. GitHub has to look at a newer one first.
    return commitAfter(history, last.position) === undefined ? { draft, author, conflicts, behind } : { draft, author }
  }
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
  const onAll: Said[] = []
  for (const entry of history) {
    if (entry.type === 'pull_request.reviewed' && entry.text !== '') onAll.push(entry)
    if (entry.type !== 'pull_request.commented') continue
    if (entry.file === undefined) onAll.push(entry)
    // GitHub names the first comment in every reply, not the one before.
    else onLines.set(entry.replyTo ?? entry.id, [...(onLines.get(entry.replyTo ?? entry.id) ?? []), entry])
  }

  const toThread = (comments: Said[], last: Said | undefined, place: Pick<Thread, 'file' | 'line'>): Thread => {
    const url = (last ?? comments.at(-1)!).url
    if (!last) return { ...place, url, comments, state: 'quiet' }
    if (last.by === author) return { ...place, url, comments, state: 'answered' }
    const commit = commitAfter(history, last.position)
    return { ...place, url, comments, state: commit ? 'changed' : 'open', commit }
  }
  const status = history.findLast((entry) => entry.type === 'pull_request.threads')
  const resolved = new Set(status?.type === 'pull_request.threads' ? status.resolved : [])
  const replied = repliedTo(history)
  const { answers, yours } = answersIn(history)
  /** For a comment that is Kiln's to deal with, unless you kept it for yourself. */
  const stateOf = ({ id }: Said) => (replied.has(id) ? 'answered' : yours.has(id) ? 'open' : 'kiln')

  const lines = [...onLines].map(([first, comments]): Thread => {
    // A look can find several at once, and not in this order.
    comments.sort((a, b) => a.id - b.id)
    const { file, line } = comments[0]!
    const last = comments.at(-1)!
    const isPerson = ({ isBot, by }: Commented) => !isBot && by !== author
    // Kiln resolves a bot's thread itself, so a person can still say there that the answer was wrong.
    const hasReturned = replied.has(first) && isPerson(last) && comments.some(({ by }) => by === author) && (!resolved.has(first) || comments[0]!.isBot === true)
    if (hasReturned) return { file, line, url: last.url, comments, state: 'open', hasReturned }
    if (resolved.has(first)) return { file, line, url: last.url, comments, state: 'resolved' }
    const isForKiln = comments.every(({ forKiln }) => forKiln) || (comments.some((entry) => entry.forKiln && isPerson(entry)) && !comments.some(({ by }) => by === author))
    if (!isForKiln) return toThread(comments, last, { file, line })
    const state = stateOf(comments[0]!)
    return { file, line, url: last.url, comments, state, forKiln: state === 'kiln' && !answers.has(first) ? [comments[0]!] : undefined }
  })
  if (onAll.length === 0) return lines

  // Each one there needs its own answer, because GitHub keeps no threads for them.
  const yourLast = onAll.findLastIndex((entry) => entry.by === author && !(entry.type === 'pull_request.commented' && entry.byKiln))
  const kilns = onAll.slice(yourLast + 1).filter(({ forKiln }) => forKiln)
  const waiting = kilns.filter((entry) => stateOf(entry) === 'kiln')
  if (waiting.length > 0) return [...lines, { url: waiting.at(-1)!.url, comments: onAll, state: 'kiln', forKiln: waiting.filter(({ id }) => !answers.has(id)) }]
  const kept = kilns.findLast((entry) => stateOf(entry) === 'open')
  if (kept) return [...lines, { url: kept.url, comments: onAll, state: 'open' }]
  // Bots only report there, such as how much the tests cover.
  const last = onAll.findLast((entry) => !entry.isBot && !(entry.type === 'pull_request.reviewed' && entry.verdict === 'approved'))
  const all = toThread(onAll, last, {})
  return [...lines, last && replied.has(last.id) ? { ...all, state: 'answered', commit: undefined } : all]
}

const repliedTo = (history: HistoryEntry[]) => new Set(history.flatMap((entry) => (entry.type === 'pull_request.replied' ? [entry.comment] : [])))

/** A comment by its number. GitHub numbers comments on lines and the others each on their own. */
export function findComment(history: HistoryEntry[], id: number): Said | undefined {
  const all = history.filter((entry) => (entry.type === 'pull_request.commented' || entry.type === 'pull_request.reviewed') && entry.id === id) as Said[]
  return all.find((entry) => 'file' in entry && entry.file !== undefined) ?? all[0]
}

export interface Reply extends CommentAnswer {
  /** What the pull request had once it was fixed. */
  commit: string
  /** It says the same as an earlier comment that was declined, so it gets the same answer. */
  isRepeat?: true
  /** You have agreed to it. The reviewer resolves the thread. */
  toPerson?: true
  /** What it answers, when that is about the pull request as a whole. */
  quote?: string
}

/** What rounds have answered so far, by comment. `yours` are the comments of people for which you had Kiln post nothing. */
function answersIn(history: HistoryEntry[]): { answers: Map<number, Reply>; yours: Set<number> } {
  const answers = new Map<number, Reply>()
  const yours = new Set<number>()
  let started: Extract<HistoryEntry, { type: 'round.started' }> | undefined
  for (const entry of history) {
    if (entry.type === 'round.started') started = entry
    if (entry.type !== 'round.finished' || entry.result === 'stopped') continue
    const toPerson = started?.needsApproval
    for (const answer of entry.answers ?? []) {
      const about = toPerson && findComment(history, answer.comment)
      const isOnLine = about && 'file' in about && about.file !== undefined
      answers.set(answer.comment, { ...answer, commit: entry.commit, toPerson, quote: about && !isOnLine ? about.text : undefined })
    }
    if (toPerson) for (const id of started?.comments ?? []) if (!answers.has(id)) yours.add(id)
  }
  return { answers, yours }
}

/** What was said that Kiln still has to deal with: the comments for next rounds, and the replies that are ready to go out. */
export function commentsForKiln(history: HistoryEntry[]): { ofBots: Said[]; ofPeople: Said[]; replies: Reply[] } {
  const { answers } = answersIn(history)
  const isReplied = repliedTo(history)
  const all = history.filter((entry) => entry.type === 'pull_request.commented')
  const same = new Map(all.flatMap((entry) => (entry.isBot && answers.get(entry.id)?.fixed === false && entry.file !== undefined ? [[whatItSays(entry), answers.get(entry.id)!] as const] : [])))

  // With Kiln's reply in it, a thread is no longer `kiln`, but it may still have to be marked as resolved.
  const replies = [...answers.values()].filter(({ comment }) => !isReplied.has(comment))
  const ofBots: Said[] = []
  const ofPeople: Said[] = []
  for (const { file, comments, forKiln = [] } of threadsOf(history)) {
    if (file === undefined || comments.some(({ isBot }) => !isBot)) {
      ofPeople.push(...forKiln)
      continue
    }
    for (const first of forKiln) {
      const before = first.type === 'pull_request.commented' ? same.get(whatItSays(first)) : undefined
      if (before) replies.push({ ...before, comment: first.id, isRepeat: true })
      else ofBots.push(first)
    }
  }
  return { ofBots, ofPeople, replies }
}

/** Whether Kiln has tried already, and found nothing new on the main branch. GitHub can be slow to notice. */
export function hasNothingToMerge(history: HistoryEntry[]): boolean {
  const started = history.findLast((entry) => entry.type === 'round.started')
  const since = started ? history.slice(history.indexOf(started)) : []
  const isUnchanged = since.some((entry) => entry.type === 'round.finished' && entry.result === 'unchanged')
  return started?.type === 'round.started' && started.update !== undefined && isUnchanged && !since.some(({ type }) => type === 'pull_request.status' || type === 'pull_request.pushed')
}

/** Whether nothing is left that Kiln or you can do, except to bring it up to date. */
export function isOnlyBehind(task: Pick<Task, 'baseCommit'>, history: HistoryEntry[]): boolean {
  const others = stepsToMerge(task, history).filter(({ text }) => text !== IS_BEHIND)
  const next = others.find(({ who }) => who !== undefined)?.who
  return statusOf(history).behind === 'kiln' && !hasNothingToMerge(history) && (next === undefined || next === 'reviewer')
}

/**
 * What the next round is about. A round is either for checks and bots, which Kiln pushes by itself, or for people, which waits for you.
 * So the first kind never has to wait. With `quietMs`, people get that long to finish what they are writing.
 */
export function nextRound(history: HistoryEntry[], checks = pullRequestChecks(history), quietMs = 0): { failed: PullRequestCheck[]; comments: Said[]; needsApproval?: true; update?: 'conflicts' } {
  // GitHub starts no checks on a pull request that conflicts, so this comes first.
  if (statusOf(history).conflicts && !hasNothingToMerge(history)) return { failed: [], comments: [], update: 'conflicts' }
  const failed = ownFailures(checks)
  const { ofBots, ofPeople } = commentsForKiln(history)
  if (failed.length > 0 || ofBots.length > 0) return { failed, comments: ofBots }
  const newest = Math.max(...threadsOf(history).flatMap(({ forKiln, comments }) => (forKiln ? comments.map(({ at }) => Date.parse(at)) : [])))
  return ofPeople.length > 0 && Date.now() - newest >= quietMs ? { failed, comments: ofPeople, needsApproval: true } : { failed, comments: [] }
}

/** Copilot says the same again after a push, also when its comment was resolved. */
const whatItSays = ({ file, text }: Commented) => `${file} ${text.replace(/\s+/g, ' ').trim().toLowerCase()}`

export interface Verdict {
  by: string
  verdict: 'approved' | 'changes requested'
  url: string
  /** The pull request got a new commit since, or Kiln answered with your agreement. */
  isOld: boolean
}

/** The last word of each reviewer, as far as they approved or asked for changes. */
export function verdictsOf(history: HistoryEntry[]): Verdict[] {
  const last = new Map<string, Verdict>()
  for (const entry of history) {
    if (entry.type !== 'pull_request.reviewed' || entry.verdict === 'commented') continue
    last.set(entry.by, { by: entry.by, verdict: entry.verdict, url: entry.url, isOld: commitAfter(history, entry.position) !== undefined || isAnsweredAfter(history, entry) })
  }
  return [...last.values()]
}

/** Whether this reviewer has had a reply from Kiln since. */
const isAnsweredAfter = (history: HistoryEntry[], { by, position }: Reviewed) =>
  history.some((entry) => entry.type === 'pull_request.replied' && entry.position > position && findComment(history, entry.comment)?.by === by)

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

const IS_BEHIND = 'It has to be brought up to date with the main branch'
const IS_DRAFT = 'It is still a draft'

/** What has to be so before it can be merged, in the order to look at it. */
export function stepsToMerge(task: Pick<Task, 'baseCommit'>, history: HistoryEntry[]): MergeStep[] {
  const { conflicts, behind } = statusOf(history)
  const isUpdating = openRound(history)?.update !== undefined
  const steps = [checksStep(task, history)]
  if (conflicts) steps.unshift({ who: isUpdating ? 'kiln' : 'you', text: 'It conflicts with the main branch' })
  const threads = threadsOf(history)
  const open = threads.filter(({ state }) => state === 'open').length
  const review = reviewStep(history)
  const ofKiln = threads.filter(({ state }) => state === 'kiln').length
  if (ofKiln > 0) steps.push({ who: 'kiln', text: `${count(ofKiln, 'comment waits', 'comments wait')} for Kiln to answer` })
  const answers: MergeStep[] = open === 0 && (ofKiln > 0 || threads.length === 0) ? [] : [open > 0 ? { who: 'you', text: `${count(open, 'thread waits', 'threads wait')} for an answer` } : { text: 'No thread waits for an answer' }]
  const draft: MergeStep = statusOf(history).draft ? { who: 'you', text: IS_DRAFT } : { text: 'It is ready for review' }
  // Last, because main can move again until then.
  const update: MergeStep[] = behind ? [{ who: behind, text: IS_BEHIND }] : []
  // Nobody is asked to review a draft.
  return [...steps, ...answers, ...(review.who === 'you' ? [review, draft] : [draft, review]), ...update]
}

/** Who has to act next on the task's pull request. Undefined while there is none, or when it is over. */
export function turnOf(task: Task, history: HistoryEntry[]): Turn | undefined {
  if (!task.pullRequest || isFinal(task.state)) return undefined
  if (isReadyAsked(task, history)) return { who: 'you', why: READY_QUESTION }
  if (isRoundAsked(task, history)) return { who: 'you', why: ROUND_QUESTION }
  if (needsYou(task.state)) return { who: 'you', why: task.state === 'waiting' ? 'Kiln waits for your answer' : 'Kiln needs your help' }
  if (task.state !== 'in_review') {
    const round = openRound(history)
    return { who: 'kiln', why: round ? `Kiln works on round ${round.round}` : 'Kiln works on it' }
  }
  if (isTakenOver(history)) return { who: 'you', why: 'You took it over' }
  const returned = threadsOf(history).find(({ hasReturned }) => hasReturned)
  if (returned) return { who: 'you', why: `${returned.comments.at(-1)!.by} wrote again after Kiln's answer`, hasReturned: true }
  const next = stepsToMerge(task, history).find(({ who }) => who !== undefined)
  return next?.who ? { who: next.who, why: next.text } : { who: 'you', why: 'It is approved and its checks have passed, so you can merge it', canMerge: true }
}

/** A dependency update that needs nothing but your merge. The Inbox has all of them as one entry. */
export const isSafeUpdate = ({ verdict }: Pick<TaskSummary, 'verdict'>): boolean => verdict?.verdict === 'safe'

/** How many entries the Inbox has for these tasks. */
export const inboxCount = (tasks: TaskSummary[]): number => {
  const waiting = tasks.filter(isForYou)
  return waiting.filter((task) => !isSafeUpdate(task)).length + (waiting.some(isSafeUpdate) ? 1 : 0)
}

/** Whether the task needs you now: for an answer, for help, for a reviewer, or to merge its pull request. */
export const isForYou = ({ state, turn }: Pick<TaskSummary, 'state' | 'turn'>): boolean => needsYou(state) || turn?.canMerge === true || turn?.hasReturned === true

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

export const ROUND_QUESTION = 'Should this go out to your reviewers?'

/** Whether a round that answers people waits for you to look at it. */
export const isRoundAsked = ({ state }: Pick<Task, 'state'>, history: HistoryEntry[]): boolean => state === 'waiting' && roundAsked(history)?.type === 'round.asked'

/** The last question about the open round, or your answer to it. */
export function roundAsked(history: HistoryEntry[]): Extract<HistoryEntry, { type: 'round.asked' | 'round.answered' }> | undefined {
  const round = openRound(history)?.round
  const last = history.findLast((entry) => (entry.type === 'round.asked' || entry.type === 'round.answered') && entry.round === round)
  return last?.type === 'round.asked' || last?.type === 'round.answered' ? last : undefined
}
