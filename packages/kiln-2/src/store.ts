import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import type { Redactor } from './redact.js'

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

export interface TaskChange {
  events?: TaskEvent[]
  state?: TaskState
  reason?: string
  factoryVersion?: string
  branch?: string
  baseCommit?: string
}

/** The same event was already recorded for the same visit. */
export class DuplicateEventError extends Error {
  override name = 'DuplicateEventError'
}

/** Each entry takes the database one version up. Never edit one that has
 * been released; add another. */
const MIGRATIONS = [
  `
  CREATE TABLE tasks (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    source     TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    repo       TEXT NOT NULL,
    title      TEXT NOT NULL,
    text       TEXT NOT NULL,
    workflow   TEXT NOT NULL,
    blocked_by TEXT NOT NULL,
    state      TEXT NOT NULL,
    reason     TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    position   INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX tasks_position ON tasks (position);

  CREATE TABLE history (
    position INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id  INTEGER NOT NULL REFERENCES tasks (id),
    at       TEXT NOT NULL,
    type     TEXT NOT NULL,
    visit    TEXT,
    data     TEXT NOT NULL
  ) STRICT;
  CREATE INDEX history_task ON history (task_id, position);
  CREATE UNIQUE INDEX history_once_per_visit ON history (task_id, visit, type) WHERE visit IS NOT NULL;
  `,
  `
  ALTER TABLE tasks ADD COLUMN factory_version TEXT;
  ALTER TABLE tasks ADD COLUMN branch TEXT;
  ALTER TABLE tasks ADD COLUMN base_commit TEXT;
  CREATE INDEX tasks_state ON tasks (state);
  `,
  // Tasks that waited before approvals were saved go back in line, to have theirs opened.
  `
  UPDATE tasks SET state = 'queued', reason = NULL WHERE state = 'waiting';
  `,
]

type Row = Record<string, SQLOutputValue>

function toTask(row: Row): Task {
  return {
    id: row.id as number,
    source: row.source as string,
    dedupeKey: row.dedupe_key as string,
    repo: row.repo as string,
    title: row.title as string,
    text: row.text as string,
    workflow: row.workflow as string,
    blockedBy: JSON.parse(row.blocked_by as string) as string[],
    state: row.state as TaskState,
    ...(row.reason !== null ? { reason: row.reason as string } : {}),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    ...(row.factory_version !== null ? { factoryVersion: row.factory_version as string } : {}),
    ...(row.branch !== null ? { branch: row.branch as string } : {}),
    ...(row.base_commit !== null ? { baseCommit: row.base_commit as string } : {}),
    position: row.position as number,
  }
}

function toEntry(row: Row): HistoryEntry {
  return {
    ...(JSON.parse(row.data as string) as object),
    type: row.type,
    ...(row.visit !== null ? { visit: row.visit } : {}),
    position: row.position,
    taskId: row.task_id,
    at: row.at,
  } as HistoryEntry
}

const isUniqueViolation = (err: unknown) => (err as { errcode?: number }).errcode === 2067

/**
 * Tasks and everything that happened to them, in one SQLite file. A task's
 * row and its history always change in one transaction, and every string is
 * redacted on the way in.
 */
export class TaskStore {
  private readonly db: DatabaseSync

  constructor(
    file: string,
    private readonly redactor: Redactor,
  ) {
    this.db = new DatabaseSync(file)
    // FULL makes a commit survive power loss, not only a crash of Kiln.
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
    `)
    this.migrate()
  }

  close(): void {
    this.db.close()
  }

  /** Adds a task, or gives the existing one with the same `dedupeKey`. */
  add(input: NewTask): { task: Task; created: boolean } {
    const task = this.redactor.json({ ...input, blockedBy: input.blockedBy ?? [] })
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM tasks WHERE dedupe_key = ?').get(task.dedupeKey)
      if (existing) return { task: toTask(existing), created: false }

      const at = new Date().toISOString()
      const { lastInsertRowid } = this.db
        .prepare(
          `INSERT INTO tasks (source, dedupe_key, repo, title, text, workflow, blocked_by, state, created_at, updated_at, position)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, 0)`,
        )
        .run(task.source, task.dedupeKey, task.repo, task.title, task.text, task.workflow, JSON.stringify(task.blockedBy), at, at)
      const id = Number(lastInsertRowid)
      this.append(id, at, { type: 'added' })
      return { task: this.require(id), created: true }
    })
  }

  /** Records what happened to a task and its new state, all or nothing. */
  record(id: number, change: TaskChange): Task {
    const { events = [], state, reason, factoryVersion, branch, baseCommit } = this.redactor.json(change)
    return this.transaction(() => {
      const before = this.require(id)
      const at = new Date().toISOString()
      this.db
        .prepare(
          `UPDATE tasks SET factory_version = COALESCE(?, factory_version), branch = COALESCE(?, branch),
             base_commit = COALESCE(?, base_commit) WHERE id = ?`,
        )
        .run(factoryVersion ?? null, branch ?? null, baseCommit ?? null, id)
      for (const event of events) this.append(id, at, event)

      if (state !== undefined && (state !== before.state || reason !== before.reason)) {
        if (FINAL_STATES.has(before.state)) throw new Error(`task ${id} is already ${before.state}`)
        this.db.prepare('UPDATE tasks SET state = ?, reason = ? WHERE id = ?').run(state, reason ?? null, id)
        this.append(id, at, { type: 'state', from: before.state, to: state, ...(reason !== undefined ? { reason } : {}) })
      }
      return this.require(id)
    })
  }

  get(id: number): Task | undefined {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    return row && toTask(row)
  }

  list(): Task[] {
    return this.db.prepare('SELECT * FROM tasks ORDER BY id').all().map(toTask)
  }

  /** Tasks in one state, oldest first. */
  inState(state: TaskState): Task[] {
    return this.db.prepare('SELECT * FROM tasks WHERE state = ? ORDER BY id').all(state).map(toTask)
  }

  /** The tasks that changed after `position`, oldest change first. Pass the
   * last one's `position` next time. 0 gives every task. */
  changedSince(position: number): Task[] {
    return this.db.prepare('SELECT * FROM tasks WHERE position > ? ORDER BY position').all(position).map(toTask)
  }

  history(id: number): HistoryEntry[] {
    return this.db.prepare('SELECT * FROM history WHERE task_id = ? ORDER BY position').all(id).map(toEntry)
  }

  private append(taskId: number, at: string, event: HistoryEvent): void {
    const { type, visit, ...data } = event as HistoryEvent & { visit?: string }
    try {
      const { lastInsertRowid } = this.db
        .prepare('INSERT INTO history (task_id, at, type, visit, data) VALUES (?, ?, ?, ?, ?)')
        .run(taskId, at, type, visit ?? null, JSON.stringify(data))
      this.db.prepare('UPDATE tasks SET position = ?, updated_at = ? WHERE id = ?').run(lastInsertRowid, at, taskId)
    } catch (err) {
      if (isUniqueViolation(err)) throw new DuplicateEventError(`task ${taskId} already has ${type} for ${visit}`)
      throw err
    }
  }

  private require(id: number): Task {
    const task = this.get(id)
    if (!task) throw new Error(`no task ${id}`)
    return task
  }

  /** IMMEDIATE takes the write lock first, so what `body` reads cannot
   * change before it writes, even with another process on the file. */
  private transaction<T>(body: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = body()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw err
    }
  }

  private migrate(): void {
    this.transaction(() => {
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version as number
      if (version > MIGRATIONS.length) {
        throw new Error('the task database was written by a newer version of Kiln. Update Kiln to open it.')
      }
      for (const sql of MIGRATIONS.slice(version)) this.db.exec(sql)
      this.db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`)
    })
  }
}
