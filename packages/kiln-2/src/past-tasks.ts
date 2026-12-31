// Finished tasks that you keep, to try a factory on them again. The page and the server both use it, so nothing here may need Node.js.
import type { RunOf } from './comparisons.js'
import { isFinal, undoneIn, type HistoryEntry, type Task, type TaskRecord, type TaskSummary, type Undone } from './task.js'

/** Everything that a finished task needs to be done again as it was, apart from what your factory says. */
export interface PastTask extends Pick<Task, 'id' | 'source' | 'dedupeKey' | 'repo' | 'title' | 'text' | 'url' | 'workflow' | 'automation' | 'reportedBy' | 'others' | 'firstTitle'> {
  /** The pull request that you merged. */
  pullRequest: string
  /** The commit that it started from. */
  start: string
  /** What you merged: from the newest commit of the main branch that the pull request had, to its last one. */
  change: { from: string; to: string }
  /** What agents asked before there was a pull request, by visit. */
  answers: { visit: string; question: string; answer: string }[]
  /** You sent the ticket on, although a stage found something missing. */
  accepted?: { visit: string; note?: string }
  /** The releases that it waited for, as its agents were told. */
  releases?: string[]
  /** The other repositories that its agents could read. */
  readable?: { repo: string; commit: string }[]
}

/** A finished task that is done again to try a factory. Nothing of it leaves Kiln. */
export interface Rerun extends Pick<PastTask, 'pullRequest' | 'start' | 'change' | 'answers' | 'accepted' | 'releases' | 'readable'> {
  /** The task that it repeats. */
  of: number
  /** The `dedupeKey` of that task. Reruns from before Kiln kept it have none. */
  key?: string
  factory: { version: string; /** The folder that it was read from. */ folder: string }
  /** It is one of the runs of a comparison. */
  comparison?: RunOf
}

export interface PastTaskSet {
  id: number
  name: string
  createdAt: string
  /** In the order you added them. */
  tasks: PastTask[]
}

/** The same with what is known now. */
export interface PastTaskSetNow extends Omit<PastTaskSet, 'tasks'> {
  tasks: (PastTask & {
    /** Why it can't be run now. */
    problem?: string
    /** Its change didn't last, so it may be no good example. */
    undone?: Undone
  })[]
}

/** What became of adding tasks to a set. */
export interface AddedPastTasks {
  sets: PastTaskSetNow[]
  refused: { id: number; title: string; why: string }[]
}

/** Long enough to say what a set is for. */
export const MAX_SET_NAME = 80

/** Why a task can't be in a set, as far as its history tells. */
export function whyNotKept({ state, pull, pullRequest }: Pick<Task, 'state' | 'pull' | 'pullRequest'>, history: HistoryEntry[]): string | undefined {
  if (pull) return "It was about somebody else's pull request, and only work that Kiln did itself can be done again"
  if (!isFinal(state)) return "It hasn't ended yet"
  if (!pullRequest || !history.some(({ type }) => type === 'pull_request.merged')) return 'Nothing of it was merged, so there is nothing to compare another run with'
  return undefined
}

/** What you said while the task was done, for another run. What came after its pull request can tell what the change looked like. */
export function answersIn(history: HistoryEntry[]): Pick<PastTask, 'answers' | 'accepted'> {
  const round = history.findIndex(({ type }) => type === 'round.started')
  const before = round === -1 ? history : history.slice(0, round)
  const answers = before.flatMap((entry) => {
    if (entry.type !== 'question.asked') return []
    const answered = before.find((other) => other.type === 'question.answered' && other.visit === entry.visit)
    return answered?.type === 'question.answered' ? [{ visit: entry.visit, question: entry.question, answer: answered.answer }] : []
  })
  const accepted = before.findLast((entry) => entry.type === 'ticket.accepted')
  return { answers, ...(accepted?.type === 'ticket.accepted' ? { accepted: { visit: accepted.visit, ...(accepted.note ? { note: accepted.note } : {}) } } : {}) }
}

/** Undone, and you didn't say that it wasn't Kiln's fault. */
export function undoneOf(history: HistoryEntry[]): Undone | undefined {
  const { undone, isExcused } = undoneIn(history)
  return isExcused ? undefined : undone
}

/** One line in the list of reruns. */
export interface RerunSummary extends TaskSummary {
  /** How often an agent asked, and was told to decide itself. */
  questions: number
  /** Only once it has ended. */
  record?: TaskRecord
}
