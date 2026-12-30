import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ComparisonNow } from '../../src/comparisons.js'
import { createRedactor } from '../../src/redact.js'
import { Repositories } from '../../src/run/repos.js'
import { Reruns } from '../../src/run/reruns.js'
import { startServer } from '../../src/server.js'
import { YAK } from './example.js'
import { REPO, setup, until } from './setup.js'

const command: [string, ...string[]] = [process.execPath, path.join(import.meta.dirname, 'changing-yak.mjs'), YAK]
const GOOD = { reason: 'It does what the ticket asks.', is_good: true }
const LIMITS = { weekly: 0.5 }

describe('comparing two factories', () => {
  let k: ReturnType<typeof setup>
  let reruns: Reruns
  let other: string
  const open = () => new Reruns({ store: k.store, runner: k.runner, home: k.home, factoryDir: k.factoryDir, redactor: createRedactor({}), repos: { [REPO]: k.repo }, adapter: 'mock', command, tasksAtOnce: 3 })
  const make = (judgment: unknown = GOOD, changes: Record<string, string> = { 'again.txt': 'Made again\n' }) => {
    k = setup({ plan: [{ steps: ['Do it'] }], build: ['Built it.'], compare_result: [{ judgment }] })
    // `setup` puts the output under the name of the stage, and this one already has its own.
    const answers = path.join(k.repo, 'test', 'fixtures', 'compare_result', 'work.json')
    writeFileSync(answers, JSON.stringify([{ output: { judgment }, tokens: { input: 1, output: 1 } }]))
    mkdirSync(path.join(k.repo, 'test', 'fixtures', 'build'), { recursive: true })
    writeFileSync(path.join(k.repo, 'test', 'fixtures', 'build', 'files.json'), JSON.stringify(changes))
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', 'files')
    reruns = open()
    other = path.join(path.dirname(k.factoryDir), 'other')
    cpSync(k.factoryDir, other, { recursive: true })
    const file = path.join(other, 'factory.yaml')
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n# Another one\n`)
  }
  beforeEach(() => make())
  afterEach(async () => {
    reruns.close()
    k.runner.close()
    await Promise.all([k.runner.idle(), reruns.runner.idle(), reruns.comparisons.idle()])
    reruns.store.close()
    k.store.close()
  })

  async function past(titles = ['One', 'Two']) {
    const set = k.runner.past.create('Set')
    for (const [index, title] of titles.entries()) {
      const id = k.add(title)
      const repositories = new Repositories(path.join(k.home, 'repos'), { [REPO]: k.repo })
      const { branch, base } = await repositories.createWorktree(REPO, id, k.worktree(id))
      writeFileSync(path.join(k.worktree(id), `merged-${index}.txt`), 'The merged change\n')
      const last = await repositories.commit(REPO, k.worktree(id), `build: ${title}`)
      k.git('fetch', '--quiet', path.join(k.home, 'repos', `${REPO}.git`), branch)
      k.git('update-ref', `refs/pull/${index + 1}/head`, 'FETCH_HEAD')
      k.git('merge', '--quiet', '--squash', 'FETCH_HEAD')
      k.git('commit', '--quiet', '-m', `${title} (#${index + 1})`)
      k.store.record(id, { branch, baseCommit: base, factoryVersion: 'v', state: 'running', events: [{ type: 'visit.finished', visit: 'build#1', output: {}, commit: last, usage: { tokens: 1, usd: 2 } }] })
      k.store.record(id, { pullRequest: `https://github.com/${REPO}/pull/${index + 1}`, state: 'done', events: [{ type: 'pull_request.merged', commit: k.git('rev-parse', 'HEAD') }] })
      expect(await k.runner.past.add(set, [id])).toEqual([])
    }
    return set
  }
  const now = () => reruns.comparisons.list()[0]!
  const reaches = async (status: ComparisonNow['status']) => {
    await until(() => now().status === status, 60_000)
    return now()
  }
  const compare = (set: number, more = {}) => reruns.comparisons.add({ set, setups: [{}, { folder: other }], times: 1, limits: LIMITS, ...more })

  it('shows before the start how the two differ and what it will probably cost', async () => {
    const set = await past()
    const preview = await reruns.comparisons.preview(set, [{}, { folder: other }])
    expect(preview).toMatchObject({ setups: [{ folder: k.factoryDir }, { folder: other }], changes: [{ text: expect.stringContaining('Nothing that Kiln uses') }], files: [{ name: 'factory.yaml' }] })
    // Two tasks of $2, on both factories.
    expect(preview.once).toMatchObject({ runs: 4, usd: 8, unknown: 0 })
    expect(reruns.list()).toEqual([])
    await expect(reruns.comparisons.preview(set, [{}, {}])).rejects.toThrow('Both are the same factory')
    await expect(reruns.comparisons.preview(9, [{}, {}])).rejects.toThrow('There is no set 9')
  })

  it('runs every task on both, the first one alone, and has each result judged', async () => {
    const set = await past()
    await compare(set)
    const done = await reaches('done')
    expect(done.runs.map(({ task, setup, time }) => [task, setup, time])).toEqual([[1, 0, 1], [1, 1, 1], [2, 0, 1], [2, 1, 1]])
    expect(done.runs.every(({ state, judgment }) => state === 'done' && judgment?.state === 'done' && judgment.isGood)).toBe(true)
    const times = done.runs.map(({ rerun }) => reruns.store.history(rerun))
    const start = (index: number) => times[index]!.find(({ type }) => type === 'visit.started')!.at
    const end = (index: number) => times[index]!.at(-1)!.at
    expect(start(1) >= end(0)).toBe(true)
    expect(start(2) >= end(1)).toBe(true)
    // None of it is on your side.
    expect(k.store.list()).toHaveLength(2)
    expect(existsSync(path.join(k.home, 'reruns', 'tasks', '1', 'judge'))).toBe(false)
  })

  it("doesn't tell the judge which factory it was, and shows it both changes", async () => {
    const seen: { prompt: string; result: string; merged: string }[] = []
    const { runner } = reruns
    const runAgent = runner.runAgent.bind(runner)
    runner.runAgent = async (visit) => {
      const [dir] = visit.readDirs!
      seen.push({ prompt: JSON.stringify(visit), result: readFileSync(path.join(dir!, 'result.diff'), 'utf8'), merged: readFileSync(path.join(dir!, 'merged.diff'), 'utf8') })
      return runAgent(visit)
    }
    await compare(await past(['One']))
    const { setups } = await reaches('done')
    expect(seen).toHaveLength(2)
    for (const { prompt, result, merged } of seen) {
      for (const { version, folder } of setups) expect(prompt.replace(/"repository":.*?\},"signal"/, '')).not.toMatch(new RegExp(`${version}|${folder}"`))
      expect(result).toContain('+Made again')
      expect(result).not.toContain('merged')
      expect(merged).toContain('+The merged change')
    }
  })

  it('stops after the first run when that fails, until you say to go on', async () => {
    // The new file is in a folder that doesn't exist, which breaks the stage.
    await reruns.runner.idle()
    reruns.store.close()
    k.runner.close()
    k.store.close()
    make(GOOD, { 'no/such/folder.txt': 'x' })
    await compare(await past())
    const stopped = await reaches('stopped')
    expect(stopped.runs).toHaveLength(1)
    expect(stopped.stopped?.reason).toMatch(/^The first run on .* failed, so the others may do the same/)
    reruns.comparisons.goOn(stopped.id)
    const done = await reaches('done')
    expect(done.runs.map(({ state }) => state)).toEqual(['failed', 'failed', 'failed', 'failed'])
  })

  it('goes on after Kiln stopped, without doing a finished run again', async () => {
    await compare(await past(), { times: 2 })
    await until(() => now().runs.filter(({ judgment }) => judgment?.state === 'done').length >= 2, 60_000)
    reruns.close()
    k.runner.close()
    await Promise.all([k.runner.idle(), reruns.runner.idle(), reruns.comparisons.idle()])
    const before = now().runs.filter(({ judgment }) => judgment?.state === 'done')
    reruns.store.close()
    k.runner = k.newRunner()
    reruns = open()
    reruns.start()
    k.runner.start()
    const done = await reaches('done')
    expect(done.runs).toHaveLength(8)
    expect(new Set(done.runs.map(({ task, setup, time }) => `${task} ${setup} ${time}`)).size).toBe(8)
    expect(done.runs.slice(0, before.length)).toEqual(before)
  }, 90_000)

  it('starts nothing over your limit, and goes on when there is room again', async () => {
    const set = await past()
    k.store.savePlanLimits({ windows: [{ limit: 'weekly', used: 0.6, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }] })
    await compare(set)
    expect(now()).toMatchObject({ status: 'limited', runs: [], waitsFor: '60% of your weekly Claude limit is used, and it stops at 50%', left: { runs: 4, usd: 8 } })
    k.runner.wake()
    expect(reruns.list()).toEqual([])
    reruns.comparisons.goOn(1, { weekly: 0.9 })
    expect((await reaches('done')).runs).toHaveLength(4)
  })

  it('can be stopped and goes on later', async () => {
    const set = await past()
    await compare(set)
    reruns.comparisons.stop(1)
    await until(() => now().runs[0]?.state === 'done')
    expect(now()).toMatchObject({ status: 'stopped', runs: [{ state: 'done' }] })
    // The set can go meanwhile, because the comparison keeps what it needs.
    await k.runner.past.remove(set)
    reruns.comparisons.goOn(1)
    expect((await reaches('done')).runs.every(({ judgment }) => judgment?.state === 'done' && judgment.isGood)).toBe(true)
  })

  it('takes over that a result is not good enough', async () => {
    reruns.store.close()
    k.runner.close()
    k.store.close()
    make({ reason: 'The export has no header.', is_good: false })
    await compare(await past(['One']))
    expect((await reaches('done')).runs[0]!.judgment).toMatchObject({ isGood: false, reason: 'The export has no header.', usage: { tokens: 2 } })
  })

  it('is reached through the API', async () => {
    const set = await past(['One'])
    const server = await startServer({ port: 0, uiDir: k.home, api: { store: k.store, runner: k.runner, reruns, user: 'me' } })
    const ask = async (target: string, body?: unknown) => {
      const res = await fetch(`${server.url}/api/comparisons${target}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as any }
    }
    try {
      const setups = [{}, { folder: other }]
      expect((await ask('/preview', { set, setups })).body.once.runs).toBe(2)
      expect((await ask('/preview', { set, setups: [{}] })).status).toBe(400)
      expect((await ask('/preview', { set, setups: [{}, {}] })).status).toBe(409)
      expect((await ask('', { set, setups, times: 0, limits: LIMITS })).status).toBe(400)
      expect(await ask('', { set, setups, times: 1, limits: LIMITS })).toEqual({ status: 201, body: { id: 1 } })
      expect((await ask('/1/stop', {})).body.comparisons).toMatchObject([{ id: 1, status: 'stopped' }])
      expect((await ask('/1/go-on', { limits: { weekly: 2 } })).status).toBe(400)
      expect((await ask('/1/go-on', { limits: { weekly: 0.8, usdPerDay: 5 } })).body.comparisons).toMatchObject([{ id: 1, status: 'running', limits: { weekly: 0.8, usdPerDay: 5 } }])
      expect((await ask('/2/stop', {})).status).toBe(404)
      await reaches('done')
      expect((await ask('/1/run-more', { times: 99 })).status).toBe(409)
      const { body: found } = await ask('/1/take-over?setup=1')
      expect(found.files).toMatchObject([{ name: 'factory.yaml' }])
      expect((await ask(`/diff?from=${found.yours.version}&to=${found.setup.version}&file=factory.yaml`)).body.text).toContain('+# Another one')
      expect((await ask('/1/take-over', { setup: 2, seen: 'x' })).status).toBe(400)
      expect((await ask('/1/take-over', { setup: 1, seen: 'x' })).status).toBe(409)
      expect((await ask('/1/take-over', { setup: 1, seen: found.yours.version })).status).toBe(200)
    } finally {
      await server.close()
    }
  })

  it('can run more after it was done, as long as the code is still there', async () => {
    const set = await past(['One'])
    await compare(set)
    await reaches('done')
    expect(() => reruns.comparisons.runMore(1, 1)).toThrow('it can only be more')
    reruns.comparisons.runMore(1, 2)
    expect((await reaches('done')).runs.map(({ setup, time }) => [setup, time])).toEqual([[0, 1], [1, 1], [0, 2], [1, 2]])
    await k.runner.past.remove(set)
    expect(() => reruns.comparisons.runMore(1, 3)).toThrow('Add these tasks to a set again first')
  })

  it('takes a factory over into your folder, only as you saw it', async () => {
    writeFileSync(path.join(k.factoryDir, 'notes.txt'), 'Mine')
    writeFileSync(path.join(other, 'workers', 'builder', 'worker.md'), readFileSync(path.join(other, 'workers', 'builder', 'worker.md'), 'utf8') + '\nBe quick.\n')
    await compare(await past(['One']))
    reruns.comparisons.stop(1)
    const seen = (await reruns.comparisons.lookAtTakeOver(1, 1))!
    expect(seen.files.map(({ name }) => name).sort()).toEqual(['factory.yaml', 'workers/builder/worker.md'])
    const mine = readFileSync(path.join(k.factoryDir, 'factory.yaml'), 'utf8')

    // You changed something in the meantime.
    writeFileSync(path.join(k.factoryDir, 'factory.yaml'), `${mine}\n# Mine\n`)
    await expect(reruns.comparisons.takeOver(1, 1, seen.yours.version)).rejects.toThrow('has changed since you looked')
    expect(readFileSync(path.join(k.factoryDir, 'factory.yaml'), 'utf8')).toContain('# Mine')

    const again = (await reruns.comparisons.lookAtTakeOver(1, 1))!
    expect(await reruns.comparisons.takeOver(1, 1, again.yours.version)).toBe(true)
    expect(readFileSync(path.join(k.factoryDir, 'workers', 'builder', 'worker.md'), 'utf8')).toContain('Be quick.')
    expect(readFileSync(path.join(k.factoryDir, 'factory.yaml'), 'utf8')).toContain('# Another one')
    expect(readFileSync(path.join(k.factoryDir, 'notes.txt'), 'utf8')).toBe('Mine')
    expect((await reruns.comparisons.lookAtTakeOver(1, 1))!.files).toEqual([])
    expect(await reruns.comparisons.takeOver(9, 1, 'x')).toBe(false)
    await until(() => reruns.runner.atWork + reruns.comparisons.atWork === 0)
  })
})
