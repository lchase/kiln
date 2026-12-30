import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRedactor } from '../../src/redact.js'
import { Repositories } from '../../src/run/repos.js'
import { Reruns } from '../../src/run/reruns.js'
import { startServer } from '../../src/server.js'
import type { TaskEvent } from '../../src/task.js'
import { YAK } from './example.js'
import { REPO, setup, until } from './setup.js'

const PLAN = { steps: ['Do it'] }
const command: [string, ...string[]] = [process.execPath, path.join(import.meta.dirname, 'changing-yak.mjs'), YAK]

describe('running a past task again', () => {
  let k: ReturnType<typeof setup>
  let reruns: Reruns
  const open = (more = {}) => new Reruns({ store: k.store, runner: k.runner, home: k.home, factoryDir: k.factoryDir, redactor: createRedactor({}), repos: { [REPO]: k.repo }, adapter: 'mock', command, ...more })
  const make = (answers: Record<string, unknown[]>) => {
    k = setup(answers)
    mkdirSync(path.join(k.repo, 'test', 'fixtures', 'build'), { recursive: true })
    writeFileSync(path.join(k.repo, 'test', 'fixtures', 'build', 'files.json'), JSON.stringify({ 'again.txt': 'Made again\n' }))
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', 'files')
    reruns = open()
  }
  beforeEach(() => make({ plan: [PLAN], build: ['Built it.'] }))
  afterEach(async () => {
    vi.unstubAllGlobals()
    reruns.close()
    k.runner.close()
    await Promise.all([k.runner.idle(), reruns.runner.idle()])
    reruns.store.close()
    k.store.close()
  })

  /** A merged task in a set, with something newer on the main branch. */
  async function past(events: TaskEvent[] = []) {
    const id = k.add('Export notes')
    const repositories = new Repositories(path.join(k.home, 'repos'), { [REPO]: k.repo })
    const { branch, base } = await repositories.createWorktree(REPO, id, k.worktree(id))
    writeFileSync(path.join(k.worktree(id), 'secret-solution.txt'), 'The merged change\n')
    const last = await repositories.commit(REPO, k.worktree(id), 'build: Export notes')
    k.git('fetch', '--quiet', path.join(k.home, 'repos', `${REPO}.git`), branch)
    k.git('update-ref', 'refs/pull/7/head', 'FETCH_HEAD')
    k.git('merge', '--quiet', '--squash', 'FETCH_HEAD')
    k.git('commit', '--quiet', '-m', 'Export notes (#7)')
    k.store.record(id, { branch, baseCommit: base, factoryVersion: 'v', state: 'running', events: [...events, { type: 'visit.finished', visit: 'build#1', output: {}, commit: last }] })
    k.store.record(id, { pullRequest: `https://github.com/${REPO}/pull/7`, state: 'done', events: [{ type: 'pull_request.merged', commit: k.git('rev-parse', 'HEAD') }] })
    const set = k.runner.past.create('Set')
    expect(await k.runner.past.add(set, [id])).toEqual([])
    return { id, set, base, last }
  }
  const home = (id: number) => path.join(k.home, 'reruns', 'tasks', String(id))
  const ended = async (id: number) => {
    await until(() => ['done', 'failed', 'cancelled'].includes(reruns.store.get(id)!.state))
    await reruns.runner.idle()
    return reruns.store.get(id)!
  }
  const prompts = (id: number) => reruns.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [readFileSync(path.join(home(id), 'visits', `${e.runId}.json`), 'utf8')] : []))

  it('goes through the whole workflow from the old commit, and leaves a change that is nowhere else', async () => {
    const asked = vi.fn()
    vi.stubGlobal('fetch', asked)
    const { id, set, base } = await past()
    const before = JSON.stringify([k.store.list(), k.store.finished()])
    const refs = k.git('for-each-ref')
    const { id: again } = await reruns.add(set, id)
    expect(await ended(again)).toMatchObject({ state: 'done', baseCommit: base, title: 'Export notes', reason: expect.stringContaining('Nothing of it is on GitHub'), rerun: { of: id } })
    expect(reruns.store.get(again)).not.toHaveProperty('pullRequest')
    expect(reruns.store.history(again)).toContainEqual(expect.objectContaining({ type: 'approval.answered', visit: 'plan#1/plan_ok', answer: 'approve', by: 'Kiln' }))

    // Only what this run made, also once its folders are gone.
    expect(existsSync(path.join(home(again), 'worktree'))).toBe(false)
    const task = reruns.store.get(again)!
    expect((await reruns.runner.changesOf(task)).files).toMatchObject([{ name: 'again.txt', status: 'added' }])
    expect((await reruns.runner.diffOf(task, 'again.txt'))?.text).toContain('+Made again')

    expect(JSON.stringify([k.store.list(), k.store.finished()])).toBe(before)
    expect(k.git('for-each-ref')).toBe(refs)
    expect(asked).not.toHaveBeenCalled()
  })

  it('has no trace of what was merged where agents can look', async () => {
    const { id, set, base, last } = await past()
    const { id: again } = await reruns.add(set, id)
    await ended(again)
    const git = (...args: string[]) => execFileSync('git', ['-C', path.join(home(again), 'repos', `${REPO}.git`), ...args], { encoding: 'utf8' }).trim()
    expect(() => git('cat-file', '-e', last)).toThrow()
    expect(git('log', '--all', '--format=%s').split('\n')).toEqual([expect.stringContaining('Export notes'), 'files', 'start'])
    expect(git('rev-parse', 'refs/remotes/origin/main')).toBe(base)
    expect(git('cat-file', '--batch-check', '--batch-all-objects')).not.toContain(last)
  })

  it('gives agents your earlier answers, and tells them to decide what else they ask', async () => {
    make({ plan: [{ question: { text: 'Which date format?', options: ['ISO', 'Local'] } }], 'plan-2': [PLAN], build: ['Built it.'] })
    const { id, set } = await past([
      { type: 'question.asked', visit: 'plan#1', question: 'CSV or JSON?', options: ['CSV', 'JSON'] },
      { type: 'question.answered', visit: 'plan#1', answer: 'CSV, always', by: 'me' },
    ])
    const { id: again } = await reruns.add(set, id)
    expect((await ended(again)).state).toBe('done')
    const [first, second] = prompts(again)
    expect(first).toContain('The answer: CSV, always')
    expect(second).toContain('Which date format?')
    expect(second).toContain('Decide this yourself')
    expect(reruns.list()).toMatchObject([{ id: again, questions: 1, record: { result: 'done' } }])
  })

  it('runs on another factory, which can change afterwards', async () => {
    const { id, set } = await past()
    const other = path.join(k.home, 'other')
    cpSync(k.factoryDir, other, { recursive: true })
    const file = path.join(other, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('model: sonnet', 'model: haiku'))
    const { id: again } = await reruns.add(set, id, { folder: other })
    writeFileSync(file, 'broken')
    await ended(again)
    expect(prompts(again)[0]).toContain('"model":"haiku"')
    expect(k.runner.versions().some(({ version }) => version === reruns.store.get(again)!.factoryVersion)).toBe(false)

    const own = k.runner.versions().find(({ isCurrent }) => isCurrent)!.version
    const { id: third } = await reruns.add(set, id, { version: own })
    expect((await ended(third)).factoryVersion).toBe(own)
    await expect(reruns.add(set, id, { folder: other })).rejects.toThrow('has mistakes')
    await expect(reruns.add(set, id, { folder: 'other' })).rejects.toThrow('whole path')
    await expect(reruns.add(set, id, { folder: '/no/such/folder' })).rejects.toThrow('There is no folder')
    await expect(reruns.add(set, id, { version: 'x' })).rejects.toThrow('no copy of version')
    await expect(reruns.add(set, 99)).rejects.toThrow('has no task 99')
  })

  it('refuses a factory without the repository', async () => {
    const { id, set } = await past()
    const other = path.join(k.home, 'other')
    cpSync(k.factoryDir, other, { recursive: true })
    const file = path.join(other, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('name: your-repo', 'name: another'))
    await expect(reruns.add(set, id, { folder: other })).rejects.toThrow(`This factory doesn't have ${REPO}`)
  })

  it('leaves a place for your own tasks, and lets them go first', async () => {
    const { id, set } = await past()
    // Nothing starts while the only free place is kept.
    k.runner.close()
    k.runner = k.newRunner({ tasksAtOnce: 2 })
    reruns.close()
    reruns.store.close()
    reruns = open()
    const { id: first } = await reruns.add(set, id)
    const { id: second } = await reruns.add(set, id)
    expect([first, second].map((one) => reruns.store.get(one)!.state).sort()).toEqual(['queued', 'running'])
    const own = k.add('My own')
    k.runner.wake()
    expect(k.store.get(own)!.state).toBe('running')
    expect(k.runner.freePlaces).toBe(0)
    await ended(first)
    await ended(second)
  })

  it('goes on after Kiln stopped in the middle', async () => {
    const { id, set } = await past()
    const { id: again } = await reruns.add(set, id)
    await until(() => reruns.store.history(again).some(({ type }) => type === 'visit.started'))
    reruns.close()
    k.runner.close()
    await reruns.runner.idle()
    reruns.store.close()
    k.runner = k.newRunner()
    reruns = open()
    reruns.start()
    expect(await ended(again)).toMatchObject({ state: 'done' })
    expect(reruns.store.history(again).filter((e) => e.type === 'visit.finished' && e.visit === 'plan#1')).toHaveLength(1)
    expect(k.store.list()).toHaveLength(1)
  })

  it('can be cancelled, and ends as failed where a task would wait for help', async () => {
    const { id, set } = await past()
    const { id: again } = await reruns.add(set, id)
    expect(await reruns.runner.cancel(again)).toBe(true)
    expect((await ended(again)).state).toBe('cancelled')

    writeFileSync(path.join(k.factoryDir, 'schemas', 'plan.json'), JSON.stringify({ type: 'object', required: ['nothing'], properties: { nothing: { type: 'string' } } }))
    const { id: wrong } = await reruns.add(set, id)
    expect((await ended(wrong)).state).toBe('failed')
    expect(reruns.runner.helpFor(reruns.store.get(wrong)!)).toBeUndefined()
  })

  it('can be started, looked at and stopped through the API, and nothing else', async () => {
    const { id, set } = await past()
    const server = await startServer({ port: 0, uiDir: k.home, api: { store: k.store, runner: k.runner, reruns, user: 'me' } })
    const ask = async (target: string, body?: unknown) => {
      const res = await fetch(`${server.url}/api/reruns${target}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as any }
    }
    try {
      expect(await ask('')).toEqual({ status: 200, body: { reruns: [] } })
      expect((await ask('', { set })).status).toBe(400)
      expect((await ask('', { set, task: id, folder: '/x', version: 'y' })).status).toBe(400)
      expect(await ask('', { set, task: id, folder: '/no/such' })).toMatchObject({ status: 409, body: { error: 'There is no folder /no/such' } })
      expect(await ask('', { set, task: id })).toEqual({ status: 201, body: { id: 1 } })
      await ended(1)
      expect((await ask('')).body.reruns).toMatchObject([{ id: 1, state: 'done', rerun: { of: id }, questions: 0 }])
      expect((await ask('/1')).body.task.title).toBe('Export notes')
      expect((await ask('/1/changes')).body.files).toMatchObject([{ name: 'again.txt' }])
      expect((await ask('/1/retry', {})).status).toBe(404)
      expect((await ask('/1/answer', {})).status).toBe(404)
      expect((await ask('/1/cancel', {})).status).toBe(409)
    } finally {
      await server.close()
    }
  })
})
