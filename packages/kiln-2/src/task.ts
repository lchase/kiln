// What the server and the page both know about tasks. Nothing here may need Node.js.

export type TaskState =
  | 'queued'
  | 'running'
  /** An approval is open. */
  | 'waiting'
  /** Kiln cannot go on without help, for example at a visit cap. */
  | 'stuck'
  | 'done'
  | 'rejected'
  | 'failed'
  | 'cancelled'

const FINAL_STATES: ReadonlySet<TaskState> = new Set(['done', 'rejected', 'failed', 'cancelled'])
export const isFinal = (state: TaskState): boolean => FINAL_STATES.has(state)

export interface NewTask {
  /** Where it came from: `manual`, `jira`, `markdown`. */
  source: string
  /** Names the item within every source, such as `jira:KILN-12`. Adding the
   * same key again gives the existing task. */
  dedupeKey: string
  repo: string
  title: string
  text: string
  workflow: string
  /** Dedupe keys of the tasks this one waits for. They may not exist yet. */
  blockedBy?: string[]
}

export interface Task extends Required<NewTask> {
  id: number
  state: TaskState
  /** Why it is in this state, when there is something to say. */
  reason?: string
  createdAt: string
  updatedAt: string
  /** The factory version it runs on from start to end. Set when it starts. */
  factoryVersion?: string
  /** Its git branch, and the commit that branch started from. */
  branch?: string
  baseCommit?: string
  /** Position of its latest history entry. */
  position: number
}

/** What a visit cost. `usd` is missing when the agent reported none. */
export interface Usage {
  tokens: number
  usd?: number
}

export type Answer = 'approve' | 'reject'

/** Something that happened to a task. `visit` names one visit to a stage,
 * such as `delivery#1/implement#2`: the second Implement in the first
 * Delivery. An approval adds its own name to the visit it is about, such as
 * `plan#1/plan_ok`. Each of these can happen once per visit. */
export type TaskEvent =
  | { type: 'visit.started'; visit: string; runId: string }
  | { type: 'visit.finished'; visit: string; output: Record<string, unknown>; usage?: Usage }
  | { type: 'visit.failed'; visit: string; reason: string; usage?: Usage }
  /** `about` is the visit whose output is to be judged. */
  | { type: 'approval.opened'; visit: string; about: string; question: string }
  | { type: 'approval.answered'; visit: string; answer: Answer; by: string; note?: string }

export type HistoryEvent = { type: 'added' } | { type: 'state'; from: TaskState; to: TaskState; reason?: string } | TaskEvent

export type HistoryEntry = HistoryEvent & {
  /** Rises with every entry, across all tasks. */
  position: number
  taskId: number
  at: string
}

/** A task as the task list shows it. */
export interface TaskSummary extends Omit<Task, 'text'> {
  /** The visit that started last. */
  visit?: string
  /** Everything its visits have cost so far. */
  usage: Usage
}

/** A stage of the task's workflow, whether it has run or not. */
export interface StageSummary {
  name: string
  displayName?: string
  worker: string
  approvals: { name: string; question: string }[]
}

export interface TaskDetails {
  task: Task
  history: HistoryEntry[]
  /** In the order they run. Empty until the task has started. */
  stages: StageSummary[]
}

/** What new tasks run on. */
export interface FactorySummary {
  name: string
  repositories: string[]
  stages: StageSummary[]
  /** Mistakes in the folder now. Kiln uses the last version without any. */
  problems: string[]
}
