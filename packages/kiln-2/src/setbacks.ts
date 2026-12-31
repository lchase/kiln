// Every moment in which finished work didn't go through at once, from what Kiln recorded. The page and the server both use it, so nothing here may need Node.js.
import type { FinishedTask } from './results.js'
import { hasPassed, labelOf, type Score } from './scores.js'
import { checkLabel, isDecision, nameLabel, ownFailures, placeOf, pullRequestChecks, type CheckResult, type HistoryEntry, type Usage } from './task.js'

export const SETBACK_KINDS = ['stage', 'you', 'checks', 'refused', 'github', 'comments', 'asked', 'help', 'lost', 'score'] as const
/**
 * - `stage`: a stage, such as Review, sent the work back.
 * - `you`: you did.
 * - `checks`: the repository's checks failed when Kiln ran them.
 * - `refused`: an agent's answer wasn't true.
 * - `github`: GitHub's checks failed on the pull request.
 * - `comments`: somebody asked for a change on the pull request.
 * - `asked`: an agent had a question, or the ticket lacked something.
 * - `help`: the task was stuck or failed.
 * - `lost`: the work came to nothing, or was undone later.
 * - `score`: a scorer didn't let it pass.
 */
export type SetbackKind = (typeof SETBACK_KINDS)[number]

/** One thing that was wrong. */
export interface Trouble {
  text: string
  /** Such as `src/app.ts:12`, or the command that failed. */
  place?: string
  /** What a command printed. */
  isLog?: true
}

export interface Setback {
  /** Stays the same for good. */
  id: string
  task: number
  kind: SetbackKind
  at: string
  /** Where the work was, such as `delivery/build`, without the counts of a visit. Missing when it was in no stage. */
  stage?: string
  /** The factory version that did the work. */
  version?: string
  /** Why, in one or two sentences by whoever said it. */
  reason: string
  /** What exactly, as far as that is known. */
  troubles: Trouble[]
  /** What the work after it cost, until the task was as far as before. For work that was lost, all that no other setback has. Missing when it needed none, or that isn't known. */
  usage?: Usage
  /** How long it waited for your answer. */
  waitedMs?: number
}

/** A setback with what the page says about its task. */
export interface ShownSetback extends Setback, Pick<FinishedTask, 'title' | 'repo' | 'source' | 'automation'> {}

export interface SetbacksNow {
  /** Newest first. */
  setbacks: ShownSetback[]
}

/** Longer texts are cut. Logs keep their end, where the reason mostly is. */
const MAX_TEXT = 4000

type Entry<T extends HistoryEntry['type']> = Extract<HistoryEntry, { type: T }>
/** A setback whose cost or wait isn't over yet. */
interface Open {
  setback: Setback
  /** Those of the same moment share what it costs. */
  isOver?: (entry: HistoryEntry) => boolean
}

/** All setbacks of a task that has ended, oldest first. `history` is all of it, and `scores` those of the task. */
export function setbacksOf({ id: task, factoryVersion: version, work, record }: Pick<FinishedTask, 'id' | 'factoryVersion' | 'work' | 'record'>, history: HistoryEntry[], scores: Score[] = []): Setback[] {
  const all: Setback[] = []
  let open: Open[] = []
  let waiting: { setback: Setback; until: ReadonlySet<HistoryEntry['type']> }[] = []
  const add = (entry: HistoryEntry, kind: SetbackKind, found: Pick<Setback, 'stage' | 'reason'> & Partial<Pick<Setback, 'troubles'>>, isOver?: Open['isOver']): Setback => {
    const setback: Setback = { id: `${entry.position}-${kind}`, task, kind, at: entry.at, ...(version ? { version } : {}), ...found, troubles: (found.troubles ?? []).map(cut) }
    all.push(setback)
    if (isOver) open.push({ setback, isOver })
    return setback
  }

  for (const [index, entry] of history.entries()) {
    if ('usage' in entry && entry.usage) spread(entry.usage, open)
    open = open.filter(({ isOver }) => !isOver?.(entry))
    waiting = waiting.filter(({ setback, until }) => {
      if (!until.has(entry.type)) return true
      setback.waitedMs = Date.parse(entry.at) - Date.parse(setback.at)
      return false
    })
    switch (entry.type) {
      case 'visit.started': {
        const sender = entry.because === undefined ? undefined : senderOf(history, index)
        if (sender) add(entry, 'stage', { stage: sender.stage, reason: entry.because!, troubles: sender.troubles }, finishes(sender.stage))
        break
      }
      case 'visit.refused':
        add(entry, 'refused', { stage: placeOf(entry.visit), reason: entry.reason }, finishes(placeOf(entry.visit)))
        break
      case 'checks.finished': {
        const failed = entry.results.filter(({ exitCode }) => exitCode !== 0)
        // Another change on the main branch broke it, which isn't the work's fault.
        const isMerge = history.some((other) => other.type === 'main.merged' && other.visit === entry.visit)
        if (failed.length > 0 && !isMerge) add(entry, 'checks', { stage: placeOf(entry.visit), reason: failed.map((result) => `${result.command} ${checkLabel(result)}.`).join(' '), troubles: failed.map(logOf) }, finishes(placeOf(entry.visit)))
        break
      }
      case 'approval.answered':
        if (entry.answer === 'revise') add(entry, 'you', { stage: stageOfGate(entry.visit), reason: entry.note || 'You gave no reason.' }, (next) => next.type === 'approval.opened' && placeOf(next.visit) === placeOf(entry.visit))
        break
      case 'round.answered':
        if (entry.answer === 'revise') add(entry, 'you', { reason: entry.note || 'You gave no reason.' }, endsRound)
        break
      case 'round.started':
        addRound(entry)
        break
      case 'question.asked':
        waiting.push({ setback: add(entry, 'asked', { stage: placeOf(entry.visit), reason: entry.question }), until: new Set(['question.answered']) })
        break
      case 'ticket.unready':
        waiting.push({ setback: add(entry, 'asked', { stage: placeOf(entry.visit), reason: 'The ticket lacked something.', troubles: entry.missing.map((text) => ({ text })) }), until: new Set(['ticket.accepted', 'ticket.changed']) })
        break
      case 'state': {
        if (entry.to === 'rejected') addLost(entry, noteOfRejection(history.slice(0, index)) ?? 'You rejected the work.')
        if (entry.to !== 'stuck' && entry.to !== 'failed') break
        const { stage, troubles } = whereItStopped(history, index)
        waiting.push({ setback: add(entry, 'help', { stage, reason: entry.reason ?? 'Nothing is known about the reason.', troubles }), until: new Set(['retried', 'rounds.added', 'pull_request.taken_over']) })
        break
      }
      case 'pull_request.closed':
        // One that Kiln only read is no work of its own.
        if (work !== 'review' && work !== 'update') addLost(entry, 'The pull request was closed without a merge.')
    }
  }

  const { undone, isExcused } = record.afterwards ?? {}
  const found = history.findLast((entry) => entry.type === 'pull_request.looked_back' && entry.undone !== undefined)
  if (undone && !isExcused && found) addLost(found, undone.how === 'reverted' ? `${undone.by} reverted it after the merge.` : 'Most of its lines were gone 30 days after the merge.')

  for (const score of scores) {
    if (score.state !== 'done' || hasPassed(score) !== false) continue
    const { id, at, visit, scorer, yours, label, reason } = score
    // When you gave another label, the agent's reason is about something else.
    const why = yours && yours.label !== label ? '' : (reason ?? '')
    all.push({ id: `${id}-score`, task, kind: 'score', at, ...(visit ? { stage: placeOf(visit) } : {}), version: score.version, reason: `${scorer.name}: ${nameLabel(labelOf(score)!).toLowerCase()}. ${why}`.trim(), troubles: [] })
  }
  return all

  /** What GitHub's checks and people found is one setback each for the whole round. Bringing it up to date is none. */
  function addRound(round: Entry<'round.started'>): void {
    if (round.update) return
    const failed = ownFailures(pullRequestChecks(history, round.position))
    if (failed.length > 0) add(round, 'github', { reason: `${failed.length === 1 ? 'This check' : 'These checks'} failed on GitHub: ${failed.map(({ name }) => name).join(', ')}.`, troubles: failed.flatMap(({ name, log }) => (log ? [{ text: log, place: name, isLog: true as const }] : [])) }, endsRound)
    const end = history.find((entry) => entry.type === 'round.finished' && entry.round === round.round)
    const answers = end?.type === 'round.finished' ? (end.answers ?? []) : []
    // One that only asked something, or was wrong, didn't lead to a change.
    const wanted = (round.comments ?? []).filter((id) => answers.find(({ comment }) => comment === id)?.fixed !== false)
    const said = history.flatMap((entry) => ((entry.type === 'pull_request.commented' || entry.type === 'pull_request.reviewed') && entry.position < round.position && wanted.includes(entry.id) && entry.text.trim() ? [entry] : []))
    if (said.length > 0) {
      const by = [...new Set(said.map((entry) => entry.by))].join(', ')
      add(round, 'comments', { reason: `${by} asked for ${said.length === 1 ? 'a change' : `${said.length} changes`} on the pull request.`, troubles: said.map((entry) => ({ text: entry.text, ...('file' in entry && entry.file ? { place: `${entry.file}${entry.line ? `:${entry.line}` : ''}` } : {}) })) }, endsRound)
    }
  }

  /** All that it cost is lost, but what other setbacks have already isn't counted twice. */
  function addLost(entry: HistoryEntry, reason: string): void {
    const total = record.usage
    const others = all.flatMap(({ usage }) => usage ?? [])
    const usd = total.usd === undefined ? undefined : Math.max(0, total.usd - others.reduce((sum, one) => sum + (one.usd ?? 0), 0))
    const setback = add(entry, 'lost', { reason })
    setback.usage = { tokens: Math.max(0, total.tokens - others.reduce((sum, one) => sum + one.tokens, 0)), ...(usd !== undefined ? { usd } : {}) }
  }
}

/** Gives the cost to what went wrong last, so that nothing counts twice. */
function spread(usage: Usage, open: Open[]): void {
  const last = open.at(-1)
  if (!last) return
  const together = open.filter(({ setback }) => setback.at === last.setback.at && setback.id.split('-')[0] === last.setback.id.split('-')[0])
  for (const { setback } of together) {
    const usd = usage.usd === undefined ? setback.usage?.usd : (setback.usage?.usd ?? 0) + usage.usd / together.length
    setback.usage = { tokens: (setback.usage?.tokens ?? 0) + usage.tokens / together.length, ...(usd !== undefined ? { usd } : {}) }
  }
}

const finishes = (stage: string) => (entry: HistoryEntry) => entry.type === 'visit.finished' && placeOf(entry.visit) === stage
const endsRound = ({ type }: HistoryEntry) => type === 'round.asked' || type === 'round.finished'
const stageOfGate = (visit: string) => placeOf(visit).split('/').slice(0, -1).join('/')

/**
 * The stage that sent the work back to the visit at `index`. Undefined when something else did, which is a setback of its own,
 * or when the visit only goes on after a break.
 */
function senderOf(history: HistoryEntry[], index: number): { stage: string; troubles: Trouble[] } | undefined {
  const senders: Entry<'visit.finished'>[] = []
  for (const entry of history.slice(0, index).toReversed()) {
    if ('visit' in entry && entry.visit && isDecision(entry.visit)) continue
    if (entry.type === 'visit.finished') senders.push(entry)
    // Stages that ran side by side all count.
    else if (entry.type === 'visit.started' && senders.length > 0) break
    else if (senders.length === 0 && LEADS_BACK.has(entry.type) && !isFine(entry)) return undefined
  }
  if (senders.length === 0) return undefined
  const found = senders.toReversed().map(({ visit, output }) => ({ stage: placeOf(visit), troubles: troublesIn(output) }))
  const stage = (found.findLast(({ troubles }) => troubles.length > 0) ?? found.at(-1)!).stage
  return { stage, troubles: found.flatMap(({ troubles }) => troubles) }
}

/** After one of these, it wasn't the last stage that sent the work back. */
const LEADS_BACK: ReadonlySet<HistoryEntry['type']> = new Set(['visit.started', 'visit.paused', 'visit.failed', 'visit.refused', 'question.asked', 'question.answered', 'checks.finished', 'approval.answered', 'round.started', 'round.answered', 'main.merged', 'retried', 'review.asked'])
const isFine = (entry: HistoryEntry) => (entry.type === 'checks.finished' && entry.results.every(({ exitCode }) => exitCode === 0)) || (entry.type === 'approval.answered' && entry.answer === 'approve')

/** What the last stage found when the task stopped there, unless a setback before has that. */
function whereItStopped(history: HistoryEntry[], index: number): { stage?: string; troubles: Trouble[] } {
  const before = history.slice(0, index)
  const last = before.findLast((entry) => 'visit' in entry && entry.visit !== undefined && !isDecision(entry.visit) && (entry.type === 'visit.started' || entry.type === 'visit.finished' || entry.type === 'visit.failed' || entry.type === 'checks.finished'))
  if (!last || !('visit' in last) || !last.visit) return { troubles: [] }
  return { stage: placeOf(last.visit), troubles: last.type === 'visit.finished' ? troublesIn(last.output) : [] }
}

const noteOfRejection = (history: HistoryEntry[]): string | undefined => {
  const answered = history.findLast((entry) => entry.type === 'approval.answered' && entry.answer === 'reject')
  return answered?.type === 'approval.answered' ? answered.note : undefined
}

const FINE: ReadonlySet<unknown> = new Set(['pass', 'passed', 'proven', 'fixed', 'ok', 'met'])

/** The entries of an output's lists that say what is wrong. A factory names its outputs as it likes, so this goes by the names that such fields mostly have. */
export function troublesIn(output: Record<string, unknown>): Trouble[] {
  return Object.values(output).flatMap((artifact) => {
    if (!isObject(artifact)) return []
    return Object.values(artifact).flatMap((list): Trouble[] => {
      if (!Array.isArray(list)) return []
      return list.flatMap((item: unknown): Trouble[] => {
        if (!isObject(item)) return []
        const text = textOf(item.problem) ?? (item.status !== undefined && !FINE.has(item.status) ? textOf(item.shows) ?? textOf(item.reason) : undefined)
        if (text === undefined) return []
        const file = textOf(item.file)
        return [{ text, ...(file ? { place: `${file}${typeof item.line === 'number' ? `:${item.line}` : ''}` } : {}) }]
      })
    })
  })
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
const logOf = ({ command, output }: CheckResult): Trouble => ({ text: output, place: command, isLog: true })

function cut(trouble: Trouble): Trouble {
  if (trouble.text.length <= MAX_TEXT) return trouble
  return { ...trouble, text: trouble.isLog ? `…${trouble.text.slice(-MAX_TEXT)}` : `${trouble.text.slice(0, MAX_TEXT)}…` }
}
