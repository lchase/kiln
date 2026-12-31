import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import type { NewTicketPlan, PlanLogEntry, TicketCheck, TicketPlan } from './plan.js'
import type { Redactor } from './redact.js'
import type { Comparison, Judgment } from './comparisons.js'
import type { PastTask, PastTaskSet, Rerun } from './past-tasks.js'
import { turnOf } from './open-pull-request.js'
import { RECORD_FORMAT, recordOf } from './record.js'
import { workOf, type FinishedTask } from './results.js'
import { judgedIn } from './update.js'
import type { Improvement } from './improvements.js'
import type { Grouping, Placed, Problem } from './problems.js'
import type { Score } from './scores.js'
import type { KnownSuggestion, PickedSuggestions } from './suggested.js'
import { setbacksOf, type Setback, type ShownSetback } from './setbacks.js'
import { hasEnded, isFinal, kindKey, placeOf, type HistoryEntry, type HistoryEvent, type NewTask, type PlanLimits, type Progress, type OtherIssue, type SkippedItem, type ReviewedPull, type CheckCounts, type CurrentCheck, type FollowInfo, lastCommit, type Task, type TaskEvent, type TaskRecord, type TaskState, type TaskSummary, type Usage } from './task.js'

export * from './task.js'

interface Live {
  currentCheck?: CurrentCheck
  pullRequest?: { commit: string; counts: CheckCounts }
}

const definedIn = (live: Live) => Object.fromEntries(Object.entries(live).filter(([, value]) => value !== undefined))

export interface TaskChange {
  /** New tasks that come of it, saved together with the rest. */
  adds?: NewTask[]
  events?: TaskEvent[]
  state?: TaskState
  reason?: string
  factoryVersion?: string
  branch?: string
  baseCommit?: string
  pullRequest?: string
  outcome?: string
  /** What the ticket says now, in its source. */
  title?: string
  text?: string
  /** For a task about several issues: what the first one is called now, and what the others say. */
  firstTitle?: string
  others?: OtherIssue[]
  /** What it still waits for. */
  blockedBy?: string[]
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
  `
  ALTER TABLE tasks ADD COLUMN url TEXT;
  `,
  // What the task's source was told last. NULL: Kiln tells it nothing. Empty: nothing yet, or that it was taken back.
  `
  ALTER TABLE tasks ADD COLUMN progress_sent TEXT;
  `,
  `
  ALTER TABLE tasks ADD COLUMN pull_request TEXT;
  `,
  // Checks that couldn't be run are done again on the same visit.
  `
  DROP INDEX history_once_per_visit;
  CREATE UNIQUE INDEX history_once_per_visit ON history (task_id, visit, type)
    WHERE visit IS NOT NULL AND type NOT IN ('checks.started', 'checks.failed');
  `,
  // Tasks used to end with their pull request. Kiln finds out what became of those.
  `
  UPDATE tasks SET state = 'in_review' WHERE state = 'done' AND pull_request IS NOT NULL;
  `,
  // One row, with what is known about the limits of your Claude plan.
  `
  CREATE TABLE plan_limits (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL) STRICT;
  `,
  // Tickets that were handed over together.
  `
  CREATE TABLE ticket_plans (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    data       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  ALTER TABLE tasks ADD COLUMN automation TEXT;
  `,
  `
  ALTER TABLE tasks ADD COLUMN outcome TEXT;
  CREATE TABLE paused_kinds (kind TEXT PRIMARY KEY, paused_at TEXT NOT NULL) STRICT;
  `,
  // The pull request that a task is about, as JSON.
  `
  ALTER TABLE tasks ADD COLUMN pull TEXT;
  `,
  `
  ALTER TABLE tasks ADD COLUMN reported_by TEXT;
  `,
  // The other issues that a task handles, as JSON.
  `
  ALTER TABLE tasks ADD COLUMN others TEXT;
  ALTER TABLE tasks ADD COLUMN first_title TEXT;
  `,
  // Up to when each schedule was looked at, by its kind of work, as JSON.
  `
  CREATE TABLE schedules (kind TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
  `,
  // What each task that has ended took, as JSON. All of it comes from the history.
  `
  CREATE TABLE records (
    task_id INTEGER PRIMARY KEY REFERENCES tasks (id),
    format  INTEGER NOT NULL,
    data    TEXT NOT NULL
  ) STRICT;
  `,
  // What you call a version of the factory.
  `
  CREATE TABLE factory_names (version TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
  `,
  // Finished tasks that you keep in sets, each as JSON with all that another run needs.
  `
  CREATE TABLE task_sets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL) STRICT;
  CREATE TABLE past_tasks (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    set_id  INTEGER NOT NULL REFERENCES task_sets (id) ON DELETE CASCADE,
    task_id INTEGER NOT NULL REFERENCES tasks (id),
    data    TEXT NOT NULL,
    UNIQUE (set_id, task_id)
  ) STRICT;
  `,
  // What a rerun repeats, as JSON. Always NULL in the database of your own tasks.
  `
  ALTER TABLE tasks ADD COLUMN rerun TEXT;
  `,
  // Two factories that do the same past tasks, and what became of each run. Always empty in the database of your own tasks.
  `
  CREATE TABLE comparisons (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL) STRICT;
  CREATE TABLE judgments (task_id INTEGER PRIMARY KEY REFERENCES tasks (id), data TEXT NOT NULL) STRICT;
  `,
  // What agents said about finished work, each as JSON, and up to which entry of the history Kiln looked for such work.
  `
  CREATE TABLE scores (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id  INTEGER NOT NULL REFERENCES tasks (id),
    position INTEGER NOT NULL,
    scorer   TEXT NOT NULL,
    data     TEXT NOT NULL,
    UNIQUE (position, scorer)
  ) STRICT;
  CREATE TABLE scored_up_to (id INTEGER PRIMARY KEY CHECK (id = 1), position INTEGER NOT NULL) STRICT;
  `,
  // What goes wrong again and again, which finding of a setback belongs where, and how the last grouping went.
  `
  CREATE TABLE problems (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL) STRICT;
  CREATE TABLE placed_findings (finding TEXT PRIMARY KEY, problem_id INTEGER NOT NULL REFERENCES problems (id), placed_by TEXT) STRICT;
  CREATE TABLE grouping (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL) STRICT;
  `,
  // Changes to the factory that agents suggested, each as JSON.
  `
  CREATE TABLE improvements (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL) STRICT;
  `,
]

/** What a task's source should be told. A task that ended without a result takes its last status back. */
const PROGRESS_NOW = `
  CASE
    WHEN state IN ('running', 'queued') AND pull_request IS NOT NULL THEN 'in review'
    WHEN state = 'running' OR (state = 'queued' AND factory_version IS NOT NULL) THEN 'started'
    WHEN state IN ('waiting', 'stuck', 'failed') THEN 'needs you'
    WHEN state = 'in_review' THEN 'in review'
    WHEN state = 'done' THEN 'done'
    ELSE ''
  END`

/** What Kiln knows about one schedule. */
export interface ScheduleState {
  /** As in the factory then. With other times it begins anew. */
  cron: string
  timeZone: string
  /** Every time up to here was seen to. */
  lookedAt: string
  /** What the last time didn't start, and why. */
  skipped: SkippedItem[]
}

type Row = Record<string, SQLOutputValue>

function toTask(row: Row): Task {
  return {
    id: row.id as number,
    source: row.source as string,
    dedupeKey: row.dedupe_key as string,
    repo: row.repo as string,
    title: row.title as string,
    text: row.text as string,
    ...(row.url !== null ? { url: row.url as string } : {}),
    workflow: row.workflow as string,
    ...(row.outcome !== null ? { outcome: row.outcome as string } : {}),
    ...(row.automation !== null ? { automation: row.automation as string } : {}),
    ...(row.pull !== null ? { pull: JSON.parse(row.pull as string) as ReviewedPull } : {}),
    ...(row.reported_by !== null ? { reportedBy: row.reported_by as string } : {}),
    ...(row.others !== null ? { others: JSON.parse(row.others as string) as OtherIssue[] } : {}),
    ...(row.rerun !== null ? { rerun: JSON.parse(row.rerun as string) as Rerun } : {}),
    ...(row.first_title !== null ? { firstTitle: row.first_title as string } : {}),
    blockedBy: JSON.parse(row.blocked_by as string) as string[],
    state: row.state as TaskState,
    ...(row.reason !== null ? { reason: row.reason as string } : {}),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    ...(row.factory_version !== null ? { factoryVersion: row.factory_version as string } : {}),
    ...(row.branch !== null ? { branch: row.branch as string } : {}),
    ...(row.base_commit !== null ? { baseCommit: row.base_commit as string } : {}),
    ...(row.pull_request !== null ? { pullRequest: row.pull_request as string } : {}),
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

const toScore = (row: Row): Score => ({ ...(JSON.parse(row.data as string) as Omit<Score, 'id' | 'task' | 'position'>), id: row.id as number, task: row.task_id as number, position: row.position as number })

const toPlan = (row: Row): TicketPlan => ({ ...(JSON.parse(row.data as string) as NewTicketPlan), id: row.id as number, createdAt: row.created_at as string, updatedAt: row.updated_at as string })

const isUniqueViolation = (err: unknown) => (err as { errcode?: number }).errcode === 2067

/**
 * Tasks and everything that happened to them, in one SQLite file. A task's
 * row and its history always change in one transaction, and every string is
 * redacted on the way in.
 */
export class TaskStore {
  private readonly db: DatabaseSync
  private readonly listeners = new Set<() => void>()
  /** By task. Only kept in memory, and no part of the history. Every change makes a new object. */
  private readonly live = new Map<number, Live>()
  /** By task, with what they were made from. */
  private readonly knownSetbacks = new Map<number, { key: string; setbacks: Setback[] }>()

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
    this.addMissingRecords()
  }

  close(): void {
    this.db.close()
  }

  /** Calls `listener` after every saved change, until the returned function is called. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Adds a task, or gives the existing one with the same `dedupeKey`. */
  add(input: NewTask): { task: Task; created: boolean } {
    const added = this.transaction(() => this.insert(input))
    if (added.created) this.changed()
    return added
  }

  /** Part of a transaction. */
  private insert(input: NewTask): { task: Task; created: boolean } {
    const task = this.redactor.json({ ...input, blockedBy: input.blockedBy ?? [] })
    const existing = this.db.prepare('SELECT * FROM tasks WHERE dedupe_key = ?').get(task.dedupeKey)
    if (existing) return { task: toTask(existing), created: false }

    const at = new Date().toISOString()
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO tasks (source, dedupe_key, repo, title, text, url, workflow, automation, pull, reported_by, others, first_title, rerun, blocked_by, state, created_at, updated_at, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(task.source, task.dedupeKey, task.repo, task.title, task.text, task.url ?? null, task.workflow, task.automation ?? null, task.pull ? JSON.stringify(task.pull) : null, task.reportedBy ?? null, task.others ? JSON.stringify(task.others) : null, task.firstTitle ?? null, task.rerun ? JSON.stringify(task.rerun) : null, JSON.stringify(task.blockedBy), task.blockedBy.length > 0 ? 'blocked' : 'queued', at, at)
    const id = Number(lastInsertRowid)
    this.append(id, at, { type: 'added' })
    return { task: this.require(id), created: true }
  }

  /** The task for this key, also when it is one of several issues in it. Ignores case, as repository names and issue keys do. */
  byKey(dedupeKey: string): Task | undefined {
    const row = this.db.prepare(`SELECT * FROM tasks WHERE dedupe_key = ?1 COLLATE NOCASE
         OR (others IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(others) WHERE value ->> '$.key' = ?1 COLLATE NOCASE)) ORDER BY id LIMIT 1`).get(this.redactor.text(dedupeKey))
    return row && toTask(row)
  }

  /** When a source added its tasks of one kind since then, without those that you started: tasks of plans that you approved, pull requests
   * that you handed over, and runs of a schedule with "Run now". */
  whenAdded(source: string, since: Date, automation?: string): string[] {
    const planned = new Set(this.plans().flatMap(({ approved, tickets }) => (approved && !approved.byItself ? tickets.map(({ key }) => key) : [])))
    const rows = this.db.prepare("SELECT created_at, dedupe_key FROM tasks WHERE source = ? AND automation IS ? AND created_at > ? AND pull ->> '$.byHand' IS NULL AND dedupe_key NOT LIKE 'schedule:%:now:%' ORDER BY created_at").all(source, automation ?? null, since.toISOString())
    return rows.filter(({ dedupe_key: key }) => !planned.has(String(key))).map(({ created_at: at }) => String(at))
  }

  /** The text without secrets, for what is kept outside the database. */
  clean(text: string): string {
    return this.redactor.text(text)
  }

  /** The same without secrets, as the database would have it. */
  cleanAll<T>(value: T): T {
    return this.redactor.json(value)
  }

  /** From now on, keeps track of what this source was told about its unfinished tasks. */
  followProgress(source: string): void {
    this.db
      .prepare(
        `UPDATE tasks SET progress_sent = '' WHERE source = ? AND progress_sent IS NULL
           AND state NOT IN ('done', 'rejected', 'cancelled')`,
      )
      .run(source)
  }

  /** The tasks whose source doesn't know their newest status. No `progress` means to take the last one back. */
  unsentProgress(source: string): { id: number; keys: string[]; progress?: Progress }[] {
    return this.db
      .prepare(`SELECT id, dedupe_key, others, ${PROGRESS_NOW} AS progress FROM tasks WHERE source = ? AND progress_sent <> ${PROGRESS_NOW} ORDER BY id`)
      .all(source)
      .map((row) => ({ id: row.id as number, keys: [row.dedupe_key as string, ...(row.others === null ? [] : (JSON.parse(row.others as string) as OtherIssue[]).map(({ key }) => key))], progress: (row.progress as Progress | '') || undefined }))
  }

  progressOf(id: number): Progress | undefined {
    return (this.db.prepare(`SELECT ${PROGRESS_NOW} AS progress FROM tasks WHERE id = ?`).get(id)?.progress as Progress | '' | undefined) || undefined
  }

  progressSent(id: number, progress: Progress | undefined): void {
    this.db.prepare('UPDATE tasks SET progress_sent = ? WHERE id = ?').run(progress ?? '', id)
  }

  /** Records what happened to a task and its new state, all or nothing. */
  /** Has a finished review start again, with the pull request as it is now. */
  askAgain(id: number, input: Pick<NewTask, 'title' | 'text' | 'pull'>): Task {
    const { title, text, pull } = this.redactor.json(input)
    const task = this.transaction(() => {
      const { state } = this.require(id)
      if (!isFinal(state)) throw new Error(`task ${id} is still ${state}`)
      const at = new Date().toISOString()
      this.db.prepare(`UPDATE tasks SET state = 'queued', reason = NULL, outcome = NULL, title = ?, text = ?, pull = ? WHERE id = ?`).run(title, text, JSON.stringify(pull), id)
      this.append(id, at, { type: 'review.asked', ...(pull?.byHand ? { byHand: true } : {}), ...(pull?.isUpdate ? { isUpdate: true } : {}) })
      this.append(id, at, { type: 'state', from: state, to: 'queued' })
      this.saveRecord(id)
      return this.require(id)
    })
    this.changed()
    return task
  }

  record(id: number, change: TaskChange): Task {
    const { events = [], state, reason, factoryVersion, branch, baseCommit, pullRequest, outcome, title, text, firstTitle, others, blockedBy, adds = [] } = this.redactor.json(change)
    const task = this.transaction(() => {
      const before = this.require(id)
      for (const added of adds) this.insert(added)
      const at = new Date().toISOString()
      this.db
        .prepare(
          `UPDATE tasks SET factory_version = COALESCE(?, factory_version), branch = COALESCE(?, branch),
             base_commit = COALESCE(?, base_commit), pull_request = COALESCE(?, pull_request), outcome = COALESCE(?, outcome),
             title = COALESCE(?, title), text = COALESCE(?, text),
             first_title = COALESCE(?, first_title), others = COALESCE(?, others),
             blocked_by = COALESCE(?, blocked_by) WHERE id = ?`,
        )
        .run(factoryVersion ?? null, branch ?? null, baseCommit ?? null, pullRequest ?? null, outcome ?? null, title ?? null, text ?? null, firstTitle ?? null, others ? JSON.stringify(others) : null, blockedBy ? JSON.stringify(blockedBy) : null, id)
      for (const event of events) this.append(id, at, event)

      if (state !== undefined && (state !== before.state || reason !== before.reason)) {
        if (isFinal(before.state)) throw new Error(`task ${id} is already ${before.state}`)
        this.db.prepare('UPDATE tasks SET state = ?, reason = ? WHERE id = ?').run(state, reason ?? null, id)
        this.append(id, at, { type: 'state', from: before.state, to: state, ...(reason !== undefined ? { reason } : {}) })
      }
      this.saveRecord(id)
      return this.require(id)
    })
    this.changed()
    return task
  }

  /** Shows which command checks the task now, or that none does. */
  setCurrentCheck(id: number, check: CurrentCheck | undefined): void {
    this.setLive(id, { currentCheck: check && this.redactor.json(check) })
  }

  /** Shows how far GitHub's checks on the task's pull request are, as of the last look. */
  setPullRequestChecks(id: number, checks: FollowInfo['checks']): void {
    const count = (result: 'passed' | 'failed' | undefined) => checks!.all.filter((check) => check.result === result).length
    this.setLive(id, { pullRequest: checks && { commit: checks.commit, counts: { passed: count('passed'), failed: count('failed'), running: count(undefined) } } })
  }

  private setLive(id: number, change: Live): void {
    const before = this.live.get(id) ?? {}
    const after = { ...before, ...change }
    // Most looks at GitHub find nothing new.
    if (isDeepStrictEqual(definedIn(before), definedIn(after))) return
    if (Object.keys(definedIn(after)).length > 0) this.live.set(id, after)
    else this.live.delete(id)
    this.changed()
  }

  /** What a page shows of a task and no history has, by task. */
  liveTasks(): ReadonlyMap<number, unknown> {
    return this.live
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

  summary({ text, ...task }: Task): TaskSummary {
    const last = this.db
      .prepare(
        // One that hasn't ended comes first. Next to each other, the last to start isn't always the last to end.
        `SELECT visit FROM history AS started WHERE task_id = ? AND type = 'visit.started'
           AND position > COALESCE((SELECT MAX(position) FROM history WHERE task_id = started.task_id AND type = 'review.asked'), 0)
         ORDER BY EXISTS (SELECT 1 FROM history WHERE task_id = started.task_id AND visit = started.visit AND type <> 'visit.started'), position DESC LIMIT 1`,
      )
      .get(task.id)
    const { currentCheck, pullRequest } = this.live.get(task.id) ?? {}
    const history = task.pullRequest || task.pull?.isUpdate ? this.history(task.id) : []
    const turn = turnOf({ ...task, text }, history)
    // Until the next look, what is known can be about an older commit.
    const checkCounts = turn && pullRequest?.commit === lastCommit(history, task) ? pullRequest?.counts : undefined
    const verdict = task.pull?.isUpdate && task.state === 'waiting' ? judgedIn(history) : undefined
    return {
      ...task,
      ...(turn ? { turn } : {}),
      ...(this.isKindPaused(task) ? { isHeld: true as const } : {}),
      ...(currentCheck ? { currentCheck } : {}),
      ...(checkCounts ? { checkCounts } : {}),
      ...(last ? { visit: last.visit as string } : {}),
      ...(verdict ? { verdict: { verdict: verdict.verdict, why: verdict.why } } : {}),
      usage: this.usageOf(task.id),
    }
  }

  /** What a task took. Undefined until it has ended. */
  recordOf(id: number): TaskRecord | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE task_id = ?').get(id)
    return row && (JSON.parse(row.data as string) as TaskRecord)
  }

  /** Every task that has ended or failed, oldest first. */
  finished(): FinishedTask[] {
    return this.db
      .prepare('SELECT tasks.*, records.data AS record FROM records JOIN tasks ON tasks.id = task_id ORDER BY tasks.id')
      .all()
      .map((row) => {
        const { id, title, repo, source, automation, pullRequest, outcome, factoryVersion, ...task } = toTask(row)
        const record = JSON.parse(row.record as string) as TaskRecord
        return { id, title, repo, source, automation, pullRequest, outcome, factoryVersion, work: workOf(task, record), record }
      })
  }

  /** What didn't go through at once in the tasks that have ended or failed, newest first. */
  setbacks(): ShownSetback[] {
    const last = new Map(this.db.prepare('SELECT task_id, MAX(position) AS position FROM history GROUP BY task_id').all().map((row) => [row.task_id, row.position]))
    const scores = this.scores()
    const found = this.finished().map((task) => {
      const own = scores.filter((score) => score.task === task.id)
      // Histories are long, and most of them never change again.
      const key = JSON.stringify([last.get(task.id), own])
      const known = this.knownSetbacks.get(task.id)
      const setbacks = known?.key === key ? known.setbacks : setbacksOf(task, this.history(task.id), own)
      this.knownSetbacks.set(task.id, { key, setbacks })
      const { title, repo, source, automation } = task
      return setbacks.map((setback) => ({ ...setback, title, repo, source, automation }))
    })
    return found.flat().sort((a, b) => b.at.localeCompare(a.at))
  }

  /** What setbacks have in common, oldest first. */
  problems(): Problem[] {
    return this.db.prepare('SELECT id, data FROM problems ORDER BY id').all().map((row) => ({ id: row.id as number, ...(JSON.parse(row.data as string) as Omit<Problem, 'id'>) }))
  }

  addProblem(problem: Pick<Problem, 'name' | 'description' | 'apartFrom'>): number {
    const data = JSON.stringify(this.redactor.json({ ...problem, at: new Date().toISOString() }))
    return Number(this.db.prepare('INSERT INTO problems (data) VALUES (?)').run(data).lastInsertRowid)
  }

  changeProblem(id: number, change: Partial<Omit<Problem, 'id'>>): void {
    const problem = this.problems().find((one) => one.id === id)
    if (!problem) return
    const { id: _, ...data } = { ...problem, ...change }
    this.db.prepare('UPDATE problems SET data = ? WHERE id = ?').run(JSON.stringify(this.redactor.json(data)), id)
  }

  /** The problem of each finding that has one, by its key. */
  placedFindings(): Map<string, Placed> {
    return new Map(this.db.prepare('SELECT * FROM placed_findings').all().map((row) => [row.finding as string, { problem: row.problem_id as number, ...(row.placed_by !== null ? { by: row.placed_by as string } : {}) }]))
  }

  /** Puts findings in a problem, unless they are in one already. Says how many weren't. */
  placeFindings(problem: number, keys: string[]): number {
    const put = this.db.prepare('INSERT INTO placed_findings (finding, problem_id) VALUES (?, ?) ON CONFLICT DO NOTHING')
    return keys.reduce((count, key) => count + Number(put.run(key, problem).changes), 0)
  }

  /** Moves findings by hand, and keeps the two problems apart from then on. One that has nothing left is gone. Gives the number of the other one. */
  moveFindings(from: number, keys: string[], to: number | Pick<Problem, 'name' | 'description'>, by: string): number {
    return this.transaction(() => {
      const id = typeof to === 'number' ? to : this.addProblem(to)
      const put = this.db.prepare('UPDATE placed_findings SET problem_id = ?, placed_by = ? WHERE finding = ? AND problem_id = ?')
      for (const key of keys) put.run(id, by, key, from)
      if (this.db.prepare('SELECT 1 FROM placed_findings WHERE problem_id = ?').get(from)) {
        const { apartFrom = [] } = this.problems().find((one) => one.id === id)!
        this.changeProblem(id, { apartFrom: [...new Set([...apartFrom, from])] })
      } else this.db.prepare('DELETE FROM problems WHERE id = ?').run(from)
      return id
    })
  }

  /** The last time that agents grouped, or the one going on. */
  grouping(): Grouping | undefined {
    const row = this.db.prepare('SELECT data FROM grouping').get()
    return row && (JSON.parse(row.data as string) as Grouping)
  }

  saveGrouping(grouping: Grouping): void {
    this.db.prepare('INSERT INTO grouping (id, data) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET data = ?1').run(JSON.stringify(this.redactor.json(grouping)))
  }

  /** Changes to the factory that agents suggested, oldest first. */
  improvements(): Improvement[] {
    return this.db.prepare('SELECT id, data FROM improvements ORDER BY id').all().map((row) => ({ id: row.id as number, ...(JSON.parse(row.data as string) as Omit<Improvement, 'id'>) }))
  }

  addImprovement(improvement: Omit<Improvement, 'id'>): number {
    return Number(this.db.prepare('INSERT INTO improvements (data) VALUES (?)').run(JSON.stringify(this.redactor.json(improvement))).lastInsertRowid)
  }

  changeImprovement(id: number, change: Partial<Omit<Improvement, 'id'>>): void {
    const improvement = this.improvements().find((one) => one.id === id)
    if (!improvement) return
    const { id: _, ...data } = { ...improvement, ...change }
    this.db.prepare('UPDATE improvements SET data = ? WHERE id = ?').run(JSON.stringify(this.redactor.json(data)), id)
  }

  /** Saves all that `body` changes, or nothing when it fails. */
  together(body: () => void): void {
    this.transaction(body)
  }

  /** Each version of the factory that a task ran on, oldest first, with when its first one started and how many haven't ended. */
  factoryVersions(): { version: string; since: string; unfinished: number }[] {
    // A review that you asked for again runs on the newest version then, so only what came after that counts.
    return this.db
      .prepare(
        `SELECT factory_version AS version, SUM(state NOT IN ('done', 'rejected', 'cancelled')) AS unfinished, MIN(COALESCE((
           SELECT MIN(at) FROM history WHERE task_id = tasks.id AND type = 'state' AND data ->> '$.to' = 'running'
             AND position > COALESCE((SELECT MAX(position) FROM history WHERE task_id = tasks.id AND type = 'review.asked'), 0)
         ), created_at)) AS since
         FROM tasks WHERE factory_version IS NOT NULL GROUP BY factory_version ORDER BY since, MIN(id)`,
      )
      .all()
      .map(({ version, since, unfinished }) => ({ version: version as string, since: since as string, unfinished: Number(unfinished) }))
  }

  /** When each task started, or started again because you were asked for another review. */
  starts(): Map<number, string> {
    return new Map(this.db
      .prepare(
        `SELECT task_id, MIN(at) AS at FROM history h WHERE type = 'state' AND data ->> '$.to' = 'running'
           AND position > COALESCE((SELECT MAX(position) FROM history WHERE task_id = h.task_id AND type = 'review.asked'), 0) GROUP BY task_id`,
      )
      .all().map((row) => [row.task_id as number, row.at as string]))
  }

  /** What you call them, by version. */
  factoryNames(): Map<string, string> {
    return new Map(this.db.prepare('SELECT version, name FROM factory_names').all().map((row) => [row.version as string, row.name as string]))
  }

  /** An empty name takes it away. */
  nameFactory(version: string, name: string): void {
    if (name === '') this.db.prepare('DELETE FROM factory_names WHERE version = ?').run(version)
    else this.db.prepare('INSERT INTO factory_names (version, name) VALUES (?1, ?2) ON CONFLICT (version) DO UPDATE SET name = ?2').run(version, this.redactor.text(name))
  }

  /** Your sets of finished tasks, oldest first. */
  sets(): PastTaskSet[] {
    const tasks = this.db.prepare('SELECT set_id, data FROM past_tasks ORDER BY id').all()
    return this.db
      .prepare('SELECT * FROM task_sets ORDER BY id')
      .all()
      .map(({ id, name, created_at: createdAt }) => ({
        id: id as number,
        name: name as string,
        createdAt: createdAt as string,
        tasks: tasks.filter((row) => row.set_id === id).map((row) => JSON.parse(row.data as string) as PastTask),
      }))
  }

  /** The sets that a task is in. */
  setsWith(id: number): number[] {
    return this.db.prepare('SELECT set_id FROM past_tasks WHERE task_id = ? ORDER BY set_id').all(id).map((row) => row.set_id as number)
  }

  addSet(name: string): number {
    return Number(this.db.prepare('INSERT INTO task_sets (name, created_at) VALUES (?, ?)').run(this.redactor.text(name), new Date().toISOString()).lastInsertRowid)
  }

  renameSet(id: number, name: string): void {
    this.db.prepare('UPDATE task_sets SET name = ? WHERE id = ?').run(this.redactor.text(name), id)
  }

  removeSet(id: number): void {
    this.db.prepare('DELETE FROM task_sets WHERE id = ?').run(id)
  }

  /** False when there is no such set. */
  keepTask(set: number, task: PastTask): boolean {
    const { changes } = this.db
      .prepare('INSERT INTO past_tasks (set_id, task_id, data) SELECT id, ?2, ?3 FROM task_sets WHERE id = ?1 ON CONFLICT (set_id, task_id) DO UPDATE SET data = excluded.data')
      .run(set, task.id, JSON.stringify(this.redactor.json(task)))
    return changes > 0
  }

  takeOut(set: number, task: number): void {
    this.db.prepare('DELETE FROM past_tasks WHERE set_id = ? AND task_id = ?').run(set, task)
  }

  /** Oldest first. */
  comparisons(): Comparison[] {
    return this.db.prepare('SELECT id, data FROM comparisons ORDER BY id').all().map((row) => ({ id: row.id as number, ...(JSON.parse(row.data as string) as Omit<Comparison, 'id'>) }))
  }

  addComparison(comparison: Omit<Comparison, 'id' | 'createdAt'>): number {
    const data = JSON.stringify(this.redactor.json({ ...comparison, createdAt: new Date().toISOString() }))
    return Number(this.db.prepare('INSERT INTO comparisons (data) VALUES (?)').run(data).lastInsertRowid)
  }

  changeComparison({ id, ...comparison }: Comparison): void {
    this.db.prepare('UPDATE comparisons SET data = ? WHERE id = ?').run(JSON.stringify(this.redactor.json(comparison)), id)
  }

  /** What is known about the result of a rerun. */
  judgmentOf(task: number): Judgment | undefined {
    const row = this.db.prepare('SELECT data FROM judgments WHERE task_id = ?').get(task)
    return row && (JSON.parse(row.data as string) as Judgment)
  }

  saveJudgment(task: number, judgment: Judgment): void {
    const data = JSON.stringify(this.redactor.json(judgment))
    this.db.prepare('INSERT INTO judgments (task_id, data) VALUES (?1, ?2) ON CONFLICT (task_id) DO UPDATE SET data = ?2').run(task, data)
  }

  /** Oldest first. */
  scores(): Score[] {
    return this.db.prepare('SELECT id, task_id, position, data FROM scores ORDER BY id').all().map(toScore)
  }

  /** Those that no agent has given yet, oldest first. */
  scoresToCome(): Score[] {
    return this.db.prepare("SELECT id, task_id, position, data FROM scores WHERE data ->> '$.state' IN ('waiting', 'running') ORDER BY id").all().map(toScore)
  }

  /** What was finished since the last look, by position: a visit, or a task. The first look finds nothing, so that no old work is judged. */
  finishedSince(): { upTo: number; entries: HistoryEntry[] } {
    const upTo = Number(this.db.prepare('SELECT COALESCE(MAX(position), 0) AS position FROM history').get()!.position)
    const from = this.db.prepare('SELECT position FROM scored_up_to').get()?.position
    if (from === undefined) {
      this.addScores(upTo, [])
      return { upTo, entries: [] }
    }
    return { upTo, entries: this.db.prepare("SELECT * FROM history WHERE position > ? AND position <= ? AND (type = 'visit.finished' OR (type = 'state' AND data ->> '$.to' IN ('done', 'cancelled'))) ORDER BY position").all(from, upTo).map(toEntry) }
  }

  /** Saves how far Kiln has looked, together with what is to be judged of it. */
  addScores(upTo: number, scores: Omit<Score, 'id'>[]): void {
    this.transaction(() => {
      for (const score of scores) {
        const { task, position, ...data } = this.redactor.json(score)
        this.db.prepare('INSERT INTO scores (task_id, position, scorer, data) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(task, position, data.scorer.name, JSON.stringify(data))
      }
      this.db.prepare('INSERT INTO scored_up_to (id, position) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET position = ?1').run(upTo)
    })
  }

  /** Changes what is known about one. What you said stays, unless `change` is about that. */
  changeScore(id: number, change: Partial<Omit<Score, 'id' | 'task' | 'position'>>): void {
    this.transaction(() => {
      const row = this.db.prepare('SELECT data FROM scores WHERE id = ?').get(id)
      if (!row) return
      const data = { ...(JSON.parse(row.data as string) as object), ...this.redactor.json(change) }
      this.db.prepare('UPDATE scores SET data = ? WHERE id = ?').run(JSON.stringify(data), id)
    })
  }

  /** Brings the task's record up to date. Part of a transaction. */
  private saveRecord(id: number): void {
    const task = this.require(id)
    const record = hasEnded(task.state) ? recordOf(task, this.history(id)) : undefined
    if (!record) this.db.prepare('DELETE FROM records WHERE task_id = ?').run(id)
    else this.db.prepare('INSERT INTO records (task_id, format, data) VALUES (?1, ?2, ?3) ON CONFLICT (task_id) DO UPDATE SET format = ?2, data = ?3').run(id, RECORD_FORMAT, JSON.stringify(record))
  }

  /** For tasks that ended with an older Kiln. */
  private addMissingRecords(): void {
    this.transaction(() => {
      const missing = this.db.prepare(`SELECT id FROM tasks WHERE state IN ('done', 'rejected', 'cancelled', 'failed') AND id NOT IN (SELECT task_id FROM records WHERE format = ?)`).all(RECORD_FORMAT)
      for (const { id } of missing) this.saveRecord(id as number)
    })
  }

  history(id: number): HistoryEntry[] {
    return this.db.prepare('SELECT * FROM history WHERE task_id = ? ORDER BY position').all(id).map(toEntry)
  }

  /** The kinds of work that you paused, by `kindKey`, with when. */
  pausedKinds(): Map<string, string> {
    return new Map(this.db.prepare('SELECT kind, paused_at FROM paused_kinds').all().map((row) => [row.kind as string, row.paused_at as string]))
  }

  pauseKind(kind: string, isPaused: boolean): void {
    if (isPaused) this.db.prepare('INSERT INTO paused_kinds (kind, paused_at) VALUES (?, ?) ON CONFLICT (kind) DO NOTHING').run(kind, new Date().toISOString())
    else this.db.prepare('DELETE FROM paused_kinds WHERE kind = ?').run(kind)
    this.changed()
  }

  /** What is known about each schedule, by `kindKey`. */
  schedules(): Map<string, ScheduleState> {
    return new Map(this.db.prepare('SELECT kind, data FROM schedules').all().map((row) => [row.kind as string, JSON.parse(row.data as string) as ScheduleState]))
  }

  /** Saves up to when it was looked at together with the tasks that were due, so neither can be there without the other. */
  saveSchedule(kind: string, state: ScheduleState, due: NewTask[] = []): void {
    this.transaction(() => {
      for (const task of due) this.insert(task)
      this.db.prepare('INSERT INTO schedules (kind, data) VALUES (?, ?) ON CONFLICT (kind) DO UPDATE SET data = excluded.data').run(kind, JSON.stringify(this.redactor.json(state)))
    })
    if (due.length > 0) this.changed()
  }

  /** Whether this task doesn't start because of that. One of a plan that you approved does, and you can pause that on its own. */
  isKindPaused({ state, factoryVersion, source, automation, dedupeKey }: Pick<Task, 'state' | 'factoryVersion' | 'source' | 'automation' | 'dedupeKey'>): boolean {
    if (state !== 'queued' || factoryVersion !== undefined || !this.pausedKinds().has(kindKey(source, automation))) return false
    return !this.plans().some(({ approved, tickets }) => approved && !approved.byItself && tickets.some(({ key }) => key === dedupeKey))
  }

  /** What a stage suggested for this repository before and shouldn't again: what you turned down, also later as a task, and what is still at work. */
  knownSuggestions(repo: string, place: string): KnownSuggestion[] {
    const rows = this.db.prepare("SELECT visit, data FROM history JOIN tasks ON tasks.id = task_id WHERE type = 'approval.answered' AND repo = ? AND data ->> '$.suggested' IS NOT NULL ORDER BY history.position").all(repo)
    const newest = new Map<string, KnownSuggestion | undefined>()
    for (const { visit, data } of rows) {
      if (placeOf(String(visit).slice(0, String(visit).lastIndexOf('/'))) !== place) continue
      const { picked, turnedDown } = (JSON.parse(String(data)) as { suggested: PickedSuggestions }).suggested
      for (const { id, title } of turnedDown) newest.set(id.toLowerCase(), { id, title, why: 'turned down' })
      for (const { id, title, key } of picked) {
        const state = this.byKey(key)?.state
        newest.set(id.toLowerCase(), state === 'rejected' || state === 'cancelled' ? { id, title, why: 'turned down' } : state !== undefined && state !== 'done' ? { id, title, why: 'has a task' } : undefined)
      }
    }
    return [...newest.values()].filter((known) => known !== undefined)
  }

  /** What was saved last about the limits of your Claude plan. Some of it can have been reset since. */
  planLimits(): PlanLimits {
    const row = this.db.prepare('SELECT data FROM plan_limits').get()
    return row ? (JSON.parse(row.data as string) as PlanLimits) : { windows: [] }
  }

  savePlanLimits(limits: PlanLimits): void {
    this.db.prepare('INSERT INTO plan_limits (id, data) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data').run(JSON.stringify(limits))
  }

  /** Oldest first. */
  plans(): TicketPlan[] {
    return this.db.prepare('SELECT * FROM ticket_plans ORDER BY id').all().map(toPlan)
  }

  plan(id: number): TicketPlan | undefined {
    const row = this.db.prepare('SELECT * FROM ticket_plans WHERE id = ?').get(id)
    return row && toPlan(row)
  }

  addPlan(plan: NewTicketPlan): TicketPlan {
    const at = new Date().toISOString()
    const row = this.db.prepare('INSERT INTO ticket_plans (data, created_at, updated_at) VALUES (?, ?, ?) RETURNING *').get(JSON.stringify(this.redactor.json(plan)), at, at)
    return toPlan(row!)
  }

  changePlan(id: number, plan: NewTicketPlan): TicketPlan {
    const row = this.db.prepare('UPDATE ticket_plans SET data = ?, updated_at = ? WHERE id = ? RETURNING *').get(JSON.stringify(this.redactor.json(plan)), new Date().toISOString(), id)
    if (!row) throw new Error(`no plan ${id}`)
    return toPlan(row)
  }

  /**
   * Saves how the check of a ticket goes. With `runId`, only while that run is the one that counts. The plan is the same as
   * before, so its `updatedAt` stays.
   */
  savePlanCheck(id: number, key: string, check: TicketCheck, runId?: string): boolean {
    return this.transaction(() => {
      const plan = this.plan(id)
      const before = plan?.checks?.[key]
      if (!plan || plan.approved || (runId !== undefined && (before?.state !== 'running' || before.runId !== runId))) return false
      const { id: _, createdAt: __, updatedAt: ___, ...content } = plan
      const data = this.redactor.json({ ...content, checks: { ...content.checks, [key]: check } })
      this.db.prepare('UPDATE ticket_plans SET data = ? WHERE id = ?').run(JSON.stringify(data), id)
      return true
    })
  }

  /** Changes what you don't approve with a plan, so its `updatedAt` stays. */
  notePlan(id: number, note: Pick<NewTicketPlan, 'source' | 'shown' | 'doneOutside' | 'start' | 'isStartSeen'>): void {
    this.transaction(() => {
      const plan = this.plan(id)
      if (!plan) return
      const { id: _, createdAt: __, updatedAt: ___, ...content } = plan
      this.db.prepare('UPDATE ticket_plans SET data = ? WHERE id = ?').run(JSON.stringify(this.redactor.json({ ...content, ...note })), id)
    })
  }

  /** Changes a plan that runs, together with any new tasks for it, and notes that in its log. */
  updatePlan(id: number, change: Partial<Omit<NewTicketPlan, 'repo' | 'approved' | 'log'>>, entry: Omit<PlanLogEntry, 'at'>, newTasks: NewTask[] = []): TicketPlan {
    const changed = this.transaction(() => {
      const plan = this.plan(id)
      if (!plan) throw new Error(`no plan ${id}`)
      const { id: _, createdAt: __, updatedAt: ___, ...content } = plan
      for (const task of newTasks) this.insert(task)
      return this.changePlan(id, { ...content, ...change, log: [...(plan.log ?? []), { at: new Date().toISOString(), ...entry }] })
    })
    this.changed()
    return changed
  }

  /** What a plan has cost so far: its tasks, and the check of its tickets. */
  planUsage({ tickets, checks = {} }: TicketPlan): Usage {
    const usages = [
      ...tickets.flatMap(({ key }) => this.byKey(key) ?? []).map(({ id }) => this.usageOf(id)),
      ...Object.values(checks).flatMap((check) => ('usage' in check && check.usage ? [check.usage] : [])),
    ]
    return usages.reduce<Usage>((sum, { tokens, usd }) => ({ tokens: sum.tokens + tokens, ...(usd === undefined && sum.usd === undefined ? {} : { usd: (sum.usd ?? 0) + (usd ?? 0) }) }), { tokens: 0 })
  }

  private usageOf(taskId: number): Usage {
    const cost = this.db.prepare("SELECT SUM(data ->> '$.usage.tokens') AS tokens, SUM(data ->> '$.usage.usd') AS usd FROM history WHERE task_id = ?").get(taskId)
    return { tokens: Number(cost?.tokens ?? 0), ...(cost?.usd != null ? { usd: cost.usd as number } : {}) }
  }

  /** Saves that the plan may start, together with its tasks. One that Kiln already has stays as it is. */
  approvePlan(id: number, { by, byItself, spendLimit }: { by: string; byItself?: true; spendLimit?: number }, tasks: NewTask[]): TicketPlan {
    const approved = this.transaction(() => {
      const plan = this.plan(id)
      if (!plan) throw new Error(`no plan ${id}`)
      for (const task of tasks) this.insert(task)
      const { id: _, createdAt: __, updatedAt: ___, later: ____, start: _____, checks, ...content } = plan
      const at = new Date().toISOString()
      const done = Object.entries(checks ?? {}).filter(([, { state }]) => state === 'done')
      return this.changePlan(id, { ...content, checks: Object.fromEntries(done), approved: { by, at, ...(byItself ? { byItself } : {}) }, spendLimit, log: [byItself ? { at, what: 'started by itself, because every ticket says what it waits for' } : { at, by, what: 'was approved' }] })
    })
    this.changed()
    return approved
  }

  /** False when there is none. */
  removePlan(id: number): boolean {
    return this.db.prepare('DELETE FROM ticket_plans WHERE id = ?').run(id).changes > 0
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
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
