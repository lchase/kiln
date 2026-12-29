// How the tasks and plans stand on the board. No React in here, so tests can call it directly.
import { START_QUESTION, type TicketPlanSummary } from '../../src/plan.js'
import { isForYou } from '../../src/open-pull-request.js'
import { VERDICT_LABELS, type Verdict } from '../../src/update.js'
import { isFinal, isPaused, needsHelp, type CheckCounts, type StageSummary, type TaskSummary } from '../../src/task.js'
import { ACTORS, asksLabel, costLabel, stateLabel, taskLabel, ticketCount, visitLabel, waitLabel, whenLabel, workerOf } from '@/lib/task-view'

export const COLUMNS = ['needsYou', 'notStarted', 'running', 'inReview', 'finished'] as const
export type ColumnName = (typeof COLUMNS)[number]

/** `task` or `plan`, never both. */
export type Entry = { key: string; task: TaskSummary; plan?: undefined } | { key: string; plan: TicketPlanSummary; task?: undefined }

export type Board = Record<ColumnName, Entry[]>

/** Where work on a task is. One that waits for its next stage has already started, so it doesn't go back a column. */
function columnOf(task: TaskSummary): ColumnName {
  if (isForYou(task)) return 'needsYou'
  if (isFinal(task.state)) return 'finished'
  if (task.state === 'running') return 'running'
  if (task.state === 'in_review' || task.pullRequest) return 'inReview'
  return task.factoryVersion ? 'running' : 'notStarted'
}

/** Every task in one column, and the plans that wait for you or were never started. The other plans show on their tasks. */
export function boardOf(tasks: TaskSummary[], plans: TicketPlanSummary[]): Board {
  const inColumn = (name: ColumnName) => tasks.filter((task) => columnOf(task) === name)
  const asTasks = (some: TaskSummary[]): Entry[] => some.map((task) => ({ key: `task ${task.id}`, task }))
  const asPlans = (some: TicketPlanSummary[]): Entry[] => some.map((plan) => ({ key: `plan ${plan.id}`, plan }))
  const since = ({ task, plan }: Entry) => (task ?? plan).updatedAt
  const toStart = ({ state, isHeld }: TaskSummary) => (state === 'blocked' ? 2 : isHeld ? 1 : 0)
  const toRun = ({ state }: TaskSummary) => (state === 'running' ? 0 : 1)
  const toMerge = ({ turn }: TaskSummary) => (turn?.who === 'you' ? 0 : 1)
  return {
    // The longest wait first, as in the Inbox.
    needsYou: [...asTasks(inColumn('needsYou')), ...asPlans(plans.filter(({ asks }) => asks))].sort((a, b) => since(a).localeCompare(since(b))),
    // What starts next comes first.
    notStarted: [
      ...asTasks(inColumn('notStarted').sort((a, b) => toStart(a) - toStart(b) || a.id - b.id)),
      ...asPlans(plans.filter(({ asks, isApproved, isEnded }) => !asks && !isApproved && !isEnded)),
    ],
    running: asTasks(inColumn('running').sort((a, b) => toRun(a) - toRun(b))),
    inReview: asTasks(inColumn('inReview').sort((a, b) => toMerge(a) - toMerge(b))),
    finished: asTasks(inColumn('finished').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))),
  }
}

/** The one color of a card. Without it, nothing about the card stands out. */
export type CardTone = 'human' | 'live' | 'pass' | 'changes' | 'destructive'

/** What a card says about where its task is. */
export interface CardStatus {
  tone?: CardTone
  label: string
  /** At the end of the line: how long it has been so, when it was added, or what it cost. */
  aside?: string
  /** When that was, for `aside`. */
  at?: string
  pullRequest?: string
  says?: string
  /** GitHub's checks, while they are what it waits for. */
  checks?: CheckCounts
}

export interface Context {
  now: Date
  stages: StageSummary[]
  /** The approved plan that the task is part of. */
  plan?: TicketPlanSummary
}

/** The same colors as on the task's own page. */
export const VERDICT_TONES: Record<Verdict, 'pass' | 'changes' | 'destructive'> = { safe: 'pass', fix: 'changes', hold: 'destructive' }

const sinceLabel = (iso: string, now: Date) => waitLabel(now.getTime() - Date.parse(iso))

export function planStatus({ asks, startsAlone, tickets, isApproved, createdAt, updatedAt }: TicketPlanSummary, now: Date): CardStatus {
  const count = isApproved ? ticketCount(tickets) : `${ticketCount(tickets)}, none started`
  if (!asks) return { label: startsAlone ? 'Starts by itself soon' : 'Put aside', aside: whenLabel(createdAt, now), at: createdAt, says: count }
  const isApproval = asks === START_QUESTION
  return { tone: 'human', label: isApproval ? 'Approval' : 'Question', aside: sinceLabel(updatedAt, now), at: updatedAt, says: isApproval ? count : asks }
}

export function taskStatus(task: TaskSummary, { now, stages, plan }: Context): CardStatus {
  const { state, turn, reason, pullRequest, updatedAt, createdAt, visit, usage } = task
  // Each step of a task is a change, so its last one is when this began.
  const since = { aside: sinceLabel(updatedAt, now), at: updatedAt }
  switch (columnOf(task)) {
    case 'needsYou':
      if (needsHelp(state)) return { ...since, tone: 'destructive', label: stateLabel(state), pullRequest, says: asksLabel(task) }
      if (task.verdict) return { ...since, tone: VERDICT_TONES[task.verdict.verdict], label: VERDICT_LABELS[task.verdict.verdict], says: task.verdict.why.replaceAll('`', '') }
      if (turn?.canMerge) return { ...since, tone: 'pass', label: 'Ready to merge', pullRequest }
      return { ...since, tone: 'human', label: turn?.hasReturned ? 'Comment' : 'Question', pullRequest, says: asksLabel(task) }
    case 'running':
      if (state === 'running') return { ...since, tone: 'live', label: (visit && workerOf(stages, visit)) || stateLabel(state), pullRequest, says: visit && visitLabel(visit) }
      return { ...since, ...whyNotNow(task, plan) }
    case 'notStarted':
      if (state === 'blocked') return { label: stateLabel(state), aside: whenLabel(createdAt, now), at: createdAt, says: reason }
      return { aside: whenLabel(createdAt, now), at: createdAt, ...whyNotNow(task, plan) }
    case 'inReview': {
      if (state !== 'in_review' || !turn) return { ...since, pullRequest, ...whyNotNow(task, plan) }
      const { passed, failed, running } = task.checkCounts ?? { passed: 0, failed: 0, running: 0 }
      const checks = turn.who === 'checks' && passed + failed + running > 0 ? task.checkCounts : undefined
      const tone = turn.who === 'you' ? 'changes' : turn.who === 'kiln' ? 'live' : undefined
      return { ...since, tone, label: ACTORS[turn.who].label, pullRequest, says: checks ? undefined : turn.why, checks }
    }
    case 'finished': {
      const ended = [state !== 'done' && stateLabel(state), !pullRequest && (task.outcome ?? (state === 'done' && 'No pull request'))].filter(Boolean).join(', ')
      return { label: whenLabel(updatedAt, now), at: updatedAt, aside: usage.tokens > 0 ? costLabel(usage) : undefined, pullRequest, says: ended || undefined }
    }
  }
}

/** Why no agent works on a task that could go on. */
function whyNotNow(task: TaskSummary, plan: TicketPlanSummary | undefined): Pick<CardStatus, 'label' | 'says'> {
  if (task.isHeld) return { label: 'Paused', says: 'You paused this kind of work' }
  if (plan?.isPaused) return { label: 'Paused', says: 'Its plan is paused' }
  if (isPaused(task)) return { label: 'Paused', says: task.reason }
  return { label: taskLabel(task), says: 'Waits for its turn' }
}

/** Such as "4 of 6 passed, 1 failed, 1 running". */
export function checkCountsLabel({ passed, failed, running }: CheckCounts): string {
  const parts = [failed > 0 && `${failed} failed`, running > 0 && `${running} running`].filter(Boolean)
  return [`${passed} of ${passed + failed + running} passed`, ...parts].join(', ')
}
