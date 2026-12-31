import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRunId } from '@lchase/yak'
import { afterEach, describe, expect, it } from 'vitest'
import type { Score } from '../../src/scores.js'
import { isPicked, whatHappened } from '../../src/run/scoring.js'
import { visitWorkflow } from '../../src/run/visit.js'
import { startServer } from '../../src/server.js'
import type { HistoryEntry } from '../../src/store.js'
import { setup, until } from './setup.js'

const LABELS = 'labels: [{ value: approve, score: 1 }, { value: block, score: 0 }]\npassingScore: 0.8'
const GOOD = { reason: 'It does what the ticket asks.', label: 'approve' }

describe('scoring finished work', () => {
  let k: ReturnType<typeof setup>
  afterEach(async () => {
    k.runner.close()
    await k.runner.idle()
    k.store.close()
  })
  const make = (answers: unknown[] = [GOOD]) => {
    k = setup({ plan: [{ steps: ['Do it'] }], build: ['Built it.'], score: answers })
    k.withoutApproval()
  }
  const write = (slug: string, settings: string, text = 'The change is small.') => {
    mkdirSync(path.join(k.factoryDir, 'scorers', slug), { recursive: true })
    writeFileSync(path.join(k.factoryDir, 'scorers', slug, 'scorer.md'), `---\nname: ${slug}\n${settings}\n${LABELS}\n---\n${text}\n`)
  }
  const scores = () => k.store.scores()
  const allOver = () => until(() => scores().length > 0 && scores().every(({ state }) => state === 'done' || state === 'failed'))
  /** A task that goes through all stages. The simple example then waits to open its pull request, or fails at that. */
  const work = async () => {
    k.runner.wake()
    const id = k.add()
    k.runner.wake()
    await until(() => k.store.history(id).some((entry) => entry.type === 'visit.finished' && entry.visit === 'build#1') && !['queued', 'running'].includes(k.store.get(id)!.state))
    return id
  }

  it('judges a stage by what the factory says, and leaves the task alone', async () => {
    make()
    write('build', 'stages: [build]\nmodel: haiku')
    write('planner', 'stages: [plan]\nsamplingRate: 0')
    const id = await work()
    await allOver()
    const { version } = k.runner.factoryFor(k.store.get(id)!.repo)
    expect(scores()).toEqual([expect.objectContaining({ task: id, visit: 'build#1', version, state: 'done', tries: 1, ...GOOD, usage: expect.objectContaining({ tokens: expect.any(Number) }), scorer: expect.objectContaining({ name: 'build', model: 'haiku' }) })])
    // Nothing of it is in the task, and nothing is left behind.
    const history = JSON.stringify(k.store.history(id))
    expect(history).not.toContain(GOOD.reason)
    expect(readdirSync(path.join(k.home, 'scores'))).toEqual([])
    expect(k.runner.freePlaces).toBe(k.runner.tasksAtOnce)
  })

  it('judges a worker wherever it works, and a whole task once it has ended', async () => {
    make()
    const text = readFileSync(path.join(k.factoryDir, 'factory.yaml'), 'utf8')
    const worker = /worker: (\S+)/.exec(text.slice(text.indexOf('build:')))![1]!
    write('by-worker', `workers: [${worker}]`)
    write('whole', 'scopeMode: task')
    const id = await work()
    await allOver()
    expect(k.store.get(id)!.state).toBe('done')
    expect(scores().map(({ scorer, visit, state }) => [scorer.name, visit, state]).filter(([name]) => name === 'whole')).toEqual([['whole', undefined, 'done']])
    expect(scores().find(({ visit }) => visit === 'build#1')).toMatchObject({ scorer: { name: 'by-worker' }, state: 'done' })
  })

  it('judges no work from before there was a scorer, and none that you called off', async () => {
    make()
    await work()
    write('build', 'stages: [build]')
    write('whole', 'scopeMode: task')
    k.runner.wake()
    await k.runner.idle()
    const { factoryVersion } = k.store.list()[0]!
    const id = k.add('Another')
    k.store.record(id, { state: 'running', factoryVersion, events: [{ type: 'visit.finished', visit: 'plan#1', output: {} }] })
    k.store.record(id, { state: 'cancelled' })
    k.runner.wake()
    await k.runner.idle()
    expect(scores()).toEqual([])
  })

  it('tries twice, and then says why it could not', async () => {
    make([{ reason: 'It is fine.', label: 'perfect' }])
    write('build', 'stages: [build]')
    await work()
    await allOver()
    expect(scores()).toMatchObject([{ state: 'failed', tries: 2, problem: expect.any(String) }])
    expect(scores()[0]!.label).toBeUndefined()
  })

  it('leaves the rest of your Claude plan to the work', async () => {
    make()
    write('build', 'stages: [build]')
    k.store.savePlanLimits({ windows: [{ limit: 'weekly', used: 0.85, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }] })
    const planLimits = k.store.savePlanLimits.bind(k.store)
    // The mock agent names no limits, which would otherwise clear them.
    k.store.savePlanLimits = () => {}
    await work()
    k.runner.wake()
    expect(scores()).toMatchObject([{ state: 'waiting', tries: 0 }])
    expect(k.runner.scoring.now().waitsFor).toContain('85% of your weekly Claude limit is used')
    k.store.savePlanLimits = planLimits
    k.store.savePlanLimits({ windows: [] })
    k.runner.wake()
    await allOver()
    expect(scores()).toMatchObject([{ state: 'done' }])
  })

  it('goes on after a restart with one that was at work', async () => {
    make()
    write('build', 'stages: [build]')
    await work()
    await allOver()
    const { id } = scores()[0]!
    k.store.changeScore(id, { state: 'running', runId: createRunId(), label: undefined, reason: undefined } as Partial<Score>)
    k.runner.close()
    await k.runner.idle()
    k.runner = k.newRunner()
    k.runner.wake()
    await allOver()
    expect(scores()).toMatchObject([{ id, state: 'done', tries: 1, ...GOOD }])
  })

  it('takes your word for a label, over the API', async () => {
    make()
    write('build', 'stages: [build]')
    await work()
    await allOver()
    const server = await startServer({ port: 0, uiDir: '', api: { store: k.store, runner: k.runner, user: 'me' } })
    const ask = async (target: string, body?: unknown) => {
      const answer = await fetch(`${server.url}/api/scores${target}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      return { status: answer.status, body: (await answer.json()) as { scorers: unknown[]; scores: (Score & { title: string })[] } }
    }
    try {
      const { body } = await ask('')
      expect(body).toMatchObject({ scorers: [{ name: 'build' }], scores: [{ title: 'Fix export', label: 'approve' }] })
      expect(JSON.stringify(body)).not.toContain('The change is small')
      const { id } = body.scores[0]!
      expect((await ask(`/${id}`, { label: 'block' })).body.scores[0]).toMatchObject({ label: 'approve', yours: { label: 'block', by: 'me' } })
      expect((await ask(`/${id}`, { label: null })).body.scores[0]!.yours).toBeUndefined()
      expect((await ask(`/${id}`, { label: 'great' })).status).toBe(409)
      expect((await ask(`/${id}`, {})).status).toBe(400)
      expect((await ask('/99', { label: 'block' })).status).toBe(404)
    } finally {
      await server.close()
    }
  })
})

it('gives the agent that judges no tools that change files', () => {
  const stage = { kind: 'work' as const, name: 'score', worker: 'x', prompt: '', artifacts: [], checks: [], skills: [], maxQuestions: 0, gates: [], to: [] }
  const tools = (onlyReads: boolean) => JSON.stringify(visitWorkflow({ stage, prompt: 'x', mayAsk: false, onlyReads }))
  expect(tools(true)).not.toMatch(/"Write"|"Edit"/)
  expect(tools(true)).toContain('"Read"')
  expect(tools(false)).toContain('"Write"')
})

it('picks as many as you ask for, and the same ones every time', () => {
  const picked = Array.from({ length: 2000 }, (_, index) => isPicked(`${index} Build`, 25))
  expect(picked.filter(Boolean).length / 2000).toBeCloseTo(0.25, 1)
  expect(picked[7]).toBe(isPicked('7 Build', 25))
  expect([isPicked('1', 0), isPicked('1', 100)]).toEqual([false, true])
})

it('tells the agent what happened, with the end of a check that failed', () => {
  const at = { at: '', taskId: 1 }
  const text = whatHappened([
    { ...at, position: 1, type: 'visit.finished', visit: 'build#1', output: { text: 'Built it.' } },
    { ...at, position: 2, type: 'checks.finished', visit: 'build#1', results: [{ command: 'npm test', exitCode: 1, output: 'one failed' }] },
    { ...at, position: 3, type: 'pull_request.reviewed', id: 1, by: 'sam', verdict: 'changes requested', text: 'Add a test.', url: '' },
  ] satisfies HistoryEntry[])
  expect(text).toContain('Built it.')
  expect(text).toContain('`npm test` failed with exit code 1\n\n    one failed')
  expect(text).toContain('A person reviewed the pull request: changes requested\n\n    Add a test.')
})
