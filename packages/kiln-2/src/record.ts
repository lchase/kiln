// What a task took, worked out from its history once it has ended.
import { turnOf } from './open-pull-request.js'
import { hasEnded, isFinal, needsYou, undoneIn, type HistoryEntry, type PullRequestOutcome, type SteppedIn, type Task, type TaskRecord, type TaskState } from './task.js'

/** Raise it when a record gets more or other content. Kiln then makes all of them again when it starts. */
export const RECORD_FORMAT = 1

const ENDS: ReadonlySet<HistoryEntry['type']> = new Set(['visit.finished', 'visit.failed', 'visit.refused', 'visit.paused', 'question.asked'])

/** What it took to get a pull request to its end, which is now. */
export function outcomeOf(history: HistoryEntry[], now = Date.now()): PullRequestOutcome {
  const since = (type: HistoryEntry['type']) => {
    const at = history.find((entry) => entry.type === type)?.at
    return at === undefined ? 0 : now - Date.parse(at)
  }
  let workMs = 0
  let tokens = 0
  let usd: number | undefined
  for (const [index, entry] of history.entries()) {
    if ('usage' in entry && entry.usage) {
      tokens += entry.usage.tokens
      if (entry.usage.usd !== undefined) usd = (usd ?? 0) + entry.usage.usd
    }
    if (entry.type !== 'visit.started') continue
    // One that was cut off has no end of its own, or only got it when you had it tried again.
    const ended = history.slice(index).find((other) => isEndOf(entry.visit, other) || (other.type === 'state' && hasEnded(other.to)))
    workMs += (ended ? Date.parse(ended.at) : now) - Date.parse(entry.at)
  }
  return { rounds: history.filter(({ type }) => type === 'round.started').length, usage: { tokens, ...(usd !== undefined ? { usd } : {}) }, workMs, openMs: since('pull_request.opened'), totalMs: since('added') }
}

const isEndOf = (visit: string, entry: HistoryEntry) => ENDS.has(entry.type) && 'visit' in entry && entry.visit === visit

/** The record of a task that has ended, or failed. Undefined for any other. */
export function recordOf(task: Task, history: HistoryEntry[]): TaskRecord | undefined {
  if (!hasEnded(task.state)) return undefined
  const last = history.findLastIndex((entry) => entry.type === 'state')
  const endedAt = history[last]?.at ?? task.updatedAt
  const { rounds, usage, workMs } = outcomeOf(history, Date.parse(endedAt))
  const visits = history.filter((entry) => entry.type === 'visit.started')
  const afterwards = undoneIn(history)
  const agents = history.flatMap((entry) => ('agent' in entry && entry.agent ? [entry.agent] : []))
  return {
    result: resultOf(task.state, history),
    endedAt,
    usage,
    unknownCosts: visits.filter(({ visit }) => !isCostKnown(history.find((entry) => isEndOf(visit, entry)))).length,
    workMs,
    ...timesOf(task, history.slice(0, last + 1)),
    steppedIn: steppedIn(history),
    wentBack: visits.filter(({ because }) => because !== undefined).length,
    rounds,
    ranWith: {
      models: unique(agents.flatMap(({ models = [] }) => models)),
      claudeCode: unique(agents.flatMap(({ claudeCode }) => claudeCode ?? [])),
      kiln: unique(visits.flatMap(({ versions }) => versions?.kiln ?? [])),
    },
    ...(Object.keys(afterwards).length > 0 ? { afterwards } : {}),
  }
}

const unique = (all: string[]) => [...new Set(all)]

/** Nobody knows what an agent cost that was stopped. One that never got to start cost nothing. */
function isCostKnown(end: HistoryEntry | undefined): boolean {
  if (!end) return false
  if ('usage' in end && end.usage) return end.usage.usd !== undefined
  return !('agent' in end && end.agent)
}

function resultOf(state: TaskState, history: HistoryEntry[]): TaskRecord['result'] {
  const has = (type: HistoryEntry['type']) => history.some((entry) => entry.type === type)
  if (state === 'done') return has('pull_request.merged') ? 'merged' : 'done'
  if (state === 'cancelled') return has('pull_request.closed') ? 'closed' : 'cancelled'
  return state === 'rejected' ? 'rejected' : 'failed'
}

/** `history` ends with the task's end. */
function timesOf(task: Task, history: HistoryEntry[]): Pick<TaskRecord, 'totalMs' | 'yourMs'> {
  let totalMs = 0
  let yourMs = 0
  // Backwards, because an update of Kiln changed some states without an entry, and the next entry tells.
  let state = task.state
  for (let index = history.length - 1; index > 0; index--) {
    const entry = history[index]!
    if (entry.type === 'state') state = entry.from
    const ms = Date.parse(entry.at) - Date.parse(history[index - 1]!.at)
    // A finished review can start again much later.
    if (ms === 0 || isFinal(state)) continue
    totalMs += ms
    if (needsYou(state) || (state === 'in_review' && turnOf({ ...task, state }, history.slice(0, index))?.who === 'you')) yourMs += ms
  }
  return { totalMs, yourMs }
}

function steppedIn(history: HistoryEntry[]): SteppedIn {
  const all: SteppedIn = { approvals: 0, questions: 0, help: 0, sentBack: 0 }
  /** Stages that ran side by side are tried again together. */
  const helped = new Set<string>()
  for (const entry of history) {
    switch (entry.type) {
      case 'approval.answered':
      case 'round.answered':
        all[entry.answer === 'revise' ? 'sentBack' : 'approvals']++
        break
      case 'pull_request.ready_answered':
      case 'update.put_aside':
        all.approvals++
        break
      case 'question.answered':
      case 'ticket.accepted':
      case 'ticket.changed':
        all.questions++
        break
      case 'retried':
      case 'rounds.added':
      case 'pull_request.taken_over':
        helped.add(entry.at)
    }
  }
  return { ...all, help: helped.size }
}
