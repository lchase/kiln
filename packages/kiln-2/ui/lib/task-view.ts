// How tasks read on the page. No React in here, so tests can call it directly.
import type { HistoryEntry, SourceStatus, StageSummary, Task, TaskDetails, TaskState, TaskSummary, Usage } from '../../src/task.js'

export type Tone = 'outline' | 'live' | 'pass' | 'changes' | 'destructive'

const STATES: Record<TaskState, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'outline' },
  running: { label: 'Running', tone: 'live' },
  waiting: { label: 'Needs you', tone: 'changes' },
  stuck: { label: 'Stuck', tone: 'destructive' },
  done: { label: 'Done', tone: 'pass' },
  rejected: { label: 'Rejected', tone: 'outline' },
  failed: { label: 'Failed', tone: 'destructive' },
  cancelled: { label: 'Cancelled', tone: 'outline' },
}
export const stateLabel = (state: TaskState) => STATES[state].label
export const stateTone = (state: TaskState) => STATES[state].tone

/** `delivery#1/build#2` reads as `delivery / build, try 2`. */
export function visitLabel(visit: string): string {
  const parts = visit.split('/').map((part) => part.split('#') as [string, string?])
  const tries = Number(parts.findLast(([, count]) => count)?.[1] ?? 1)
  return parts.map(([name]) => name).join(' / ') + (tries > 1 ? `, try ${tries}` : '')
}

export function sourceLabel({ source, dedupeKey }: Pick<Task, 'source' | 'dedupeKey'>): string {
  if (source === 'manual') return 'Added here'
  const name = source === 'github' ? 'GitHub' : source.charAt(0).toUpperCase() + source.slice(1)
  return `${name} ${dedupeKey.replace(`${source}:`, '')}`
}

/** The agent doesn't always report a price, so tokens stand in for it. */
export function costLabel({ usd, tokens }: Usage): string {
  if (usd !== undefined) return usd > 0 && usd < 0.01 ? '< $0.01' : `$${usd.toFixed(2)}`
  return tokens === 0 ? '–' : `${tokensLabel(tokens)} tokens`
}

export const tokensLabel = (tokens: number) => (tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`)

const clock = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The time for today, and the day for anything older. */
export function whenLabel(iso: string, now: Date): string {
  const at = new Date(iso)
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (at >= midnight) return clock(at)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (at >= yesterday) return 'Yesterday'
  const year = at.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return at.toLocaleDateString([], { day: 'numeric', month: 'short', year })
}

export function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export interface Totals {
  running: number
  queued: number
  waiting: number
  usage: Usage
}

export function totals(tasks: TaskSummary[]): Totals {
  const count = (state: TaskState) => tasks.filter((task) => task.state === state).length
  const priced = tasks.flatMap(({ usage }) => (usage.usd === undefined ? [] : [usage.usd]))
  return {
    running: count('running'),
    queued: count('queued'),
    waiting: count('waiting'),
    usage: {
      tokens: tasks.reduce((sum, { usage }) => sum + usage.tokens, 0),
      ...(priced.length > 0 ? { usd: priced.reduce((sum, usd) => sum + usd, 0) } : {}),
    },
  }
}

export interface StageResult {
  visit: string
  name: string
  value: unknown
}

/** What the stages produced, or only what one visit did. */
export function outputsOf(history: HistoryEntry[], visit?: string): StageResult[] {
  return history.flatMap((entry) =>
    entry.type === 'visit.finished' && (visit === undefined || entry.visit === visit)
      ? Object.entries(entry.output).map(([name, value]) => ({ visit: entry.visit, name, value }))
      : [],
  )
}

type Opened = Extract<HistoryEntry, { type: 'approval.opened' }>
type Answered = Extract<HistoryEntry, { type: 'approval.answered' }>

/** The question the task waits on. */
export function openApproval({ task, history }: Pick<TaskDetails, 'task' | 'history'>): Opened | undefined {
  if (task.state !== 'waiting') return undefined
  return history.findLast((entry): entry is Opened => entry.type === 'approval.opened')
}

/** Why the task no longer waits, for a page that still shows its question. */
export function whyClosed({ task, history }: Pick<TaskDetails, 'task' | 'history'>): string {
  const last = history.findLast((entry): entry is Answered => entry.type === 'approval.answered')
  if (!last || task.state === 'cancelled') return `This task is ${stateLabel(task.state).toLowerCase()}.`
  return `${last.by} already ${last.answer === 'approve' ? 'approved' : 'rejected'} this.${last.note ? ` Their note: ${last.note}` : ''}`
}

export interface PathStep {
  key: string
  name: string
  detail: string
  state: 'done' | 'now' | 'failed' | 'later'
}

/** The task's stages and approvals from first to last, with how far it got. Only follows straight workflows, like the
 * server for now. */
export function pathOf({ stages, history, task }: TaskDetails, now: Date): PathStep[] {
  return stages.flatMap((stage) => {
    const visit = `${stage.name}#1`
    return [stageStep(stage, visit, history, task, now), ...stage.approvals.map((gate) => approvalStep(gate.name, `${visit}/${gate.name}`, history, task))]
  })
}

function stageStep(stage: StageSummary, visit: string, history: HistoryEntry[], task: Task, now: Date): PathStep {
  const step = { key: visit, name: stage.displayName ?? stage.name }
  const started = history.find((e) => e.type === 'visit.started' && e.visit === visit)
  if (!started) return { ...step, detail: stage.worker, state: 'later' }
  const ended = history.find((e) => (e.type === 'visit.finished' || e.type === 'visit.failed') && e.visit === visit)
  const took = (until: number) => `${stage.worker} · ${durationLabel(until - Date.parse(started.at))}`
  if (ended) return { ...step, detail: took(Date.parse(ended.at)), state: ended.type === 'visit.finished' ? 'done' : 'failed' }
  // It never ended, so either it is running or the task was stopped under it.
  if (task.state === 'running') return { ...step, detail: `${took(now.getTime())}, running`, state: 'now' }
  return { ...step, detail: `${stage.worker} · stopped`, state: 'failed' }
}

function approvalStep(name: string, visit: string, history: HistoryEntry[], task: Task): PathStep {
  const step = { key: visit, name }
  const answered = history.find((e) => e.type === 'approval.answered' && e.visit === visit)
  if (answered?.type === 'approval.answered') {
    const yes = answered.answer === 'approve'
    return { ...step, detail: `${yes ? 'approved' : 'rejected'} by ${answered.by}`, state: yes ? 'done' : 'failed' }
  }
  const isOpen = task.state === 'waiting' && history.some((e) => e.type === 'approval.opened' && e.visit === visit)
  return { ...step, detail: 'waits for you', state: isOpen ? 'now' : 'later' }
}

/** One line of the task's history: who, and what happened. Undefined for what another line already says. */
export function describeEntry(entry: HistoryEntry): { who: string; text: string } | undefined {
  switch (entry.type) {
    case 'added':
      return { who: 'Kiln', text: 'Task added.' }
    case 'visit.started':
      return { who: visitLabel(entry.visit), text: 'Started.' }
    case 'visit.finished':
      return { who: visitLabel(entry.visit), text: `Finished. Produced ${Object.keys(entry.output).join(', ')}.` }
    case 'visit.failed':
      return { who: visitLabel(entry.visit), text: `Failed. ${entry.reason}` }
    case 'approval.opened':
      return { who: visitLabel(entry.visit), text: `Asked: ${entry.question}` }
    case 'approval.answered':
      return { who: entry.by, text: `${entry.answer === 'approve' ? 'Approved' : 'Rejected'}.${entry.note ? ` ${entry.note}` : ''}` }
    case 'state': {
      if (entry.to === 'waiting' || entry.to === 'rejected' || (entry.to === 'queued' && entry.from === 'waiting')) return undefined
      // A failed stage has its own line. A failure outside any stage has only this one.
      const reason = entry.reason ? ` ${entry.reason}` : ''
      return { who: 'Kiln', text: `${stateLabel(entry.to)}.${reason}` }
    }
  }
}

export const heldLabel = (held: number) => (held === 1 ? '1 more is ready, and waits for its turn' : `${held} more are ready, and wait for their turn`)

export const hasProblem = ({ down, problems, updates }: SourceStatus) =>
  Boolean(down || problems.length > 0 || updates?.down || updates?.problems.length)

/** "started, needs you and done" */
export const listLabel = (words: readonly string[]) => words.join(', ').replace(/, ([^,]*)$/, ' and $1')
