import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRedactor } from '../src/redact.js'
import { DuplicateEventError, TaskStore, type NewTask } from '../src/store.js'

const TASK: NewTask = {
  source: 'jira',
  dedupeKey: 'jira:KILN-1',
  repo: 'web',
  title: 'Fix export',
  text: 'It does nothing.',
  workflow: 'feature',
  blockedBy: ['jira:KILN-0'],
}
const started = (visit: string) => ({ type: 'visit.started', visit, runId: `run-${visit}` }) as const

describe('TaskStore', () => {
  let dir: string
  let file: string
  let store: TaskStore
  const open = () => new TaskStore(file, createRedactor({}))

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kiln2-store-'))
    file = path.join(dir, 'kiln.db')
    store = open()
  })
  afterEach(() => store.close())

  it('keeps a task and its history when reopened', () => {
    const { task, created } = store.add(TASK)
    expect(created).toBe(true)
    expect(task).toMatchObject({ ...TASK, state: 'blocked' })
    store.record(task.id, { state: 'running', events: [started('implement#1')] })
    const history = store.history(task.id)

    store.close()
    store = open()
    expect(store.get(task.id)).toMatchObject({ ...TASK, state: 'running' })
    expect(store.history(task.id)).toEqual(history)
  })

  it('creates one task when the same item is added twice, also from two connections', () => {
    const second = open()
    const first = store.add(TASK)
    const again = second.add({ ...TASK, title: 'Changed title' })
    second.close()
    expect(again).toEqual({ task: first.task, created: false })
    expect(store.list()).toHaveLength(1)
    expect(store.history(first.task.id)).toHaveLength(1)
  })

  it('records every visit to a stage that runs more than once', () => {
    const { id } = store.add(TASK).task
    store.record(id, { state: 'running', events: [started('delivery#1/implement#1')] })
    store.record(id, {
      events: [
        { type: 'visit.finished', visit: 'delivery#1/implement#1', output: { commit: 'abc' } },
        started('delivery#1/implement#2'),
      ],
    })
    expect(store.history(id)).toMatchObject([
      { type: 'added' },
      { type: 'visit.started', visit: 'delivery#1/implement#1', runId: 'run-delivery#1/implement#1' },
      { type: 'state', from: 'blocked', to: 'running' },
      { type: 'visit.finished', visit: 'delivery#1/implement#1', output: { commit: 'abc' } },
      { type: 'visit.started', visit: 'delivery#1/implement#2' },
    ])
  })

  it('refuses to record the same event for a visit twice, and then changes nothing', () => {
    const { id } = store.add(TASK).task
    const before = store.record(id, { events: [started('a#1')] })
    expect(() => store.record(id, { state: 'running', events: [started('b#1'), started('a#1')] })).toThrow(DuplicateEventError)
    expect(store.get(id)).toEqual(before)
    expect(store.history(id)).toHaveLength(2)
  })

  it('keeps the reason for a state, and never leaves a final state', () => {
    const { id } = store.add(TASK).task
    expect(store.record(id, { state: 'stuck', reason: 'review sent it back 3 times' }).reason).toBe('review sent it back 3 times')
    expect(store.record(id, { state: 'running' }).reason).toBeUndefined()
    store.record(id, { state: 'failed', reason: 'tests' })
    store.record(id, { state: 'queued' })
    store.record(id, { state: 'rejected', reason: 'tests' })
    expect(() => store.record(id, { state: 'running' })).toThrow(`task ${id} is already rejected`)
    // Recovery may apply the same outcome again.
    expect(store.record(id, { state: 'rejected', reason: 'tests' }).state).toBe('rejected')
  })

  it('gives only the tasks that changed since a position', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((dedupeKey) => store.add({ ...TASK, dedupeKey }).task.id) as [number, number, number]
    const seen = store.changedSince(0)
    expect(seen.map((t) => t.id)).toEqual([a, b, c])
    const position = seen.at(-1)?.position ?? 0
    expect(store.changedSince(position)).toEqual([])

    store.record(c, { state: 'running' })
    store.record(a, { events: [started('x#1')] })
    store.record(b, {})
    expect(store.changedSince(position).map((t) => t.id)).toEqual([c, a])
  })

  it('removes secrets before anything reaches the disk', async () => {
    const secret = `ghp_${'aB3'.repeat(12)}`
    const { id } = store.add({ ...TASK, title: secret, text: `use ${secret}` }).task
    store.record(id, {
      events: [{ type: 'visit.finished', visit: 'a#1', output: { log: [secret] } }],
      state: 'failed',
      reason: `bad ${secret}`,
    })
    expect(store.get(id)).toMatchObject({ text: 'use [redacted]', reason: 'bad [redacted]' })
    const files = await readdir(dir)
    expect(files).toContain('kiln.db-wal')
    for (const name of files) expect((await readFile(path.join(dir, name))).includes(secret)).toBe(false)
  })

  it('puts a task that waited before approvals were saved back in line', () => {
    const { id } = store.add(TASK).task
    store.record(id, { state: 'waiting', reason: 'Is this right?' })
    store.close()
    const db = new DatabaseSync(file)
    db.exec('ALTER TABLE tasks DROP COLUMN automation; ALTER TABLE tasks DROP COLUMN pull; ALTER TABLE tasks DROP COLUMN reported_by; DROP TABLE schedules; DROP TABLE records; DROP TABLE factory_names; ALTER TABLE tasks DROP COLUMN rerun; DROP TABLE past_tasks; DROP TABLE task_sets; DROP TABLE improvements; DROP TABLE placed_findings; DROP TABLE problems; DROP TABLE grouping; DROP TABLE scores; DROP TABLE scored_up_to; DROP TABLE judgments; DROP TABLE comparisons; ALTER TABLE tasks DROP COLUMN others; ALTER TABLE tasks DROP COLUMN first_title; ALTER TABLE tasks DROP COLUMN outcome; DROP TABLE paused_kinds; ALTER TABLE tasks DROP COLUMN url; ALTER TABLE tasks DROP COLUMN progress_sent; ALTER TABLE tasks DROP COLUMN pull_request; DROP TABLE plan_limits; DROP TABLE ticket_plans; PRAGMA user_version = 2')
    db.close()
    store = open()
    expect(store.get(id)).toMatchObject({ state: 'queued' })
    expect(store.get(id)?.reason).toBeUndefined()
  })

  it('follows the pull requests of tasks that had ended with one in an older Kiln', () => {
    const [withOne, without] = ['a', 'b'].map((dedupeKey) => store.add({ ...TASK, dedupeKey }).task.id) as [number, number]
    store.record(withOne, { state: 'done', pullRequest: 'https://github.com/me/app/pull/2' })
    store.record(without, { state: 'done' })
    store.close()
    const db = new DatabaseSync(file)
    db.exec('ALTER TABLE tasks DROP COLUMN automation; ALTER TABLE tasks DROP COLUMN pull; ALTER TABLE tasks DROP COLUMN reported_by; DROP TABLE schedules; DROP TABLE records; DROP TABLE factory_names; ALTER TABLE tasks DROP COLUMN rerun; DROP TABLE past_tasks; DROP TABLE task_sets; DROP TABLE improvements; DROP TABLE placed_findings; DROP TABLE problems; DROP TABLE grouping; DROP TABLE scores; DROP TABLE scored_up_to; DROP TABLE judgments; DROP TABLE comparisons; ALTER TABLE tasks DROP COLUMN others; ALTER TABLE tasks DROP COLUMN first_title; ALTER TABLE tasks DROP COLUMN outcome; DROP TABLE paused_kinds; DROP TABLE plan_limits; DROP TABLE ticket_plans; PRAGMA user_version = 7')
    db.close()
    store = open()
    expect([withOne, without].map((id) => store.get(id)?.state)).toEqual(['in_review', 'done'])
  })

  it('has a record of a task only while it has ended', () => {
    const { id } = store.add({ ...TASK, blockedBy: [] }).task
    expect(store.recordOf(id)).toBeUndefined()
    store.record(id, { state: 'failed' })
    expect(store.recordOf(id)?.result).toBe('failed')
    store.record(id, { state: 'queued', events: [{ type: 'retried', by: 'me' }] })
    expect(store.recordOf(id)).toBeUndefined()
    store.record(id, { state: 'done' })
    expect(store.recordOf(id)).toMatchObject({ result: 'done', steppedIn: { help: 1 } })
    store.askAgain(id, { title: 'Again', text: '', pull: { number: 1, author: 'maria', into: 'main' } })
    expect(store.recordOf(id)).toBeUndefined()
    store.record(id, { state: 'rejected' })
    expect(store.recordOf(id)?.result).toBe('rejected')
  })

  it('makes the records of tasks that ended with an older Kiln', () => {
    const ids = ['a', 'b', 'c'].map((dedupeKey) => store.add({ ...TASK, dedupeKey }).task.id)
    store.record(ids[0]!, { state: 'done' })
    store.record(ids[1]!, { state: 'cancelled' })
    const before = ids.map((id) => store.recordOf(id))
    store.close()
    const db = new DatabaseSync(file)
    db.exec(`DELETE FROM records WHERE task_id = ${ids[0]}; UPDATE records SET format = 0, data = '{}'`)
    db.close()
    store = open()
    expect(ids.map((id) => store.recordOf(id))).toEqual(before)
    expect(before[2]).toBeUndefined()
  })

  it('lists every task that has ended, with its record', () => {
    const [merged, review] = [store.add({ ...TASK, dedupeKey: 'a' }).task.id, store.add({ ...TASK, dedupeKey: 'b', pull: { number: 1, author: 'maria', into: 'main' } }).task.id]
    store.add({ ...TASK, dedupeKey: 'c' })
    store.record(merged, { state: 'done', factoryVersion: 'v1', events: [{ type: 'pull_request.merged' }] })
    store.record(review, { state: 'cancelled' })
    expect(store.finished()).toMatchObject([
      { id: merged, title: TASK.title, factoryVersion: 'v1', work: 'change', record: { result: 'merged' } },
      { id: review, work: 'review', record: { result: 'cancelled' } },
    ])
  })

  it('lists what went wrong in tasks that have ended, also after more has happened', () => {
    const [ended, running] = ['a', 'b'].map((dedupeKey) => store.add({ ...TASK, dedupeKey }).task.id) as [number, number]
    const refused = { type: 'visit.refused' as const, visit: 'build#1', reason: 'There is no such file', output: {} }
    store.record(running, { events: [refused] })
    store.record(ended, { state: 'done', events: [refused, { type: 'pull_request.merged' }] })
    expect(store.setbacks()).toMatchObject([{ task: ended, kind: 'refused', reason: 'There is no such file', title: TASK.title }])
    store.record(ended, { events: [{ type: 'pull_request.looked_back', undone: { how: 'reverted', by: 'maria', at: new Date().toISOString(), commit: 'abc' } }] })
    expect(store.setbacks().map(({ kind }) => kind).sort()).toEqual(['lost', 'refused'])
  })

  it('refuses a database from a newer version', () => {
    store.close()
    const db = new DatabaseSync(file)
    db.exec('PRAGMA user_version = 999')
    db.close()
    expect(open).toThrow(/newer version of Kiln/)
    store = new TaskStore(':memory:', createRedactor({}))
  })

  it('has no half-changed task after being killed again and again while writing', async () => {
    const { id } = store.add(TASK).task
    const src = (name: string) => JSON.stringify(path.join(import.meta.dirname, '..', 'src', name))
    const script = `
      import { TaskStore } from ${src('store.ts')}
      import { createRedactor } from ${src('redact.ts')}
      const store = new TaskStore(${JSON.stringify(file)}, createRedactor({}))
      for (let n = store.history(${id}).length; ; n++) {
        store.record(${id}, {
          events: [{ type: 'visit.started', visit: 'a#' + n }, { type: 'visit.finished', visit: 'a#' + n, output: {} }],
          state: store.get(${id}).state === 'running' ? 'waiting' : 'running',
        })
        if (n % 5 === 0) console.log(n)
      }
    `
    for (let round = 0; round < 8; round++) {
      const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', script])
      await new Promise((resolve) => child.stdout.once('data', resolve))
      await new Promise((resolve) => setTimeout(resolve, round * 3))
      const closed = new Promise((resolve) => child.once('close', resolve))
      child.kill('SIGKILL')
      await closed

      const task = store.get(id)
      const history = store.history(id)
      const changes = history.slice(1)
      expect(changes.length % 3).toBe(0)
      expect(changes.length).toBeGreaterThan(0)
      expect(changes.at(-1)).toMatchObject({ type: 'state', to: task?.state, position: task?.position })
    }
  }, 90_000)
})
