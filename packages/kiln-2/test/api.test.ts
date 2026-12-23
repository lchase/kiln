import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '../src/server.js'
import { REPO, setup } from './run/setup.js'

describe('/api/tasks', () => {
  let kiln: ReturnType<typeof setup>
  let server: RunningServer
  beforeEach(async () => {
    kiln = setup({ plan: [{ steps: ['Do it'] }] })
    server = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, runner: kiln.runner, user: 'lawrence' } })
  })
  afterEach(async () => {
    await kiln.runner.idle()
    await server.close()
    kiln.store.close()
  })

  const call = async (path: string, body?: unknown, type = 'application/json') => {
    const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) }
    const res = await fetch(`${server.url}/api/tasks${path}`, init)
    return { status: res.status, body: (await res.json()) as Record<string, any> }
  }

  it('adds a task, runs it, and shows its history', async () => {
    const added = await call('', { repo: REPO, title: 'Fix export', text: 'It does nothing.' })
    expect(added).toMatchObject({ status: 201, body: { task: { id: 1, workflow: 'Simple', source: 'manual' } } })
    await kiln.runner.idle()

    expect((await call('')).body.tasks).toMatchObject([{ id: 1, state: 'waiting' }])
    const { task, history } = (await call('/1')).body
    expect(task.reason).toBe('Is this plan right?')
    expect(history.at(-1)).toMatchObject({ type: 'state', to: 'waiting' })

    expect((await call('/1/cancel', {})).body.task.state).toBe('cancelled')
    expect(await call('/1/cancel', {})).toMatchObject({ status: 409, body: { error: 'Task 1 is already cancelled' } })
  })

  it('answers an approval once, also from two windows at the same time', async () => {
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    const approve = { approval: 'plan#1/plan_ok', answer: 'approve' }
    expect((await call('/1/answer', { approval: 'plan#1/plan_ok', answer: 'maybe' })).status).toBe(400)
    expect(await call('/1/answer', { ...approve, answer: 'reject', note: ' ' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('why') } })
    expect((await call('/1/answer', { ...approve, approval: 'other#1/ok' })).status).toBe(409)

    const both = await Promise.all([call('/1/answer', approve), call('/1/answer', approve)])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    expect(both.find(({ status }) => status === 409)?.body.error).toBe('lawrence already approved this')
    await kiln.runner.idle()
    const { history } = (await call('/1')).body
    expect(history.filter((e: { type: string }) => e.type === 'approval.answered')).toMatchObject([{ by: 'lawrence' }])
    expect(history.filter((e: { visit?: string; type: string }) => e.type === 'visit.started' && e.visit === 'build#1')).toHaveLength(1)
  })

  it('explains what is wrong and adds nothing', async () => {
    expect(await call('', { repo: 'a/b', title: 'x', text: '' })).toMatchObject({ status: 422, body: { error: expect.stringContaining('a/b') } })
    expect((await call('', { repo: REPO, title: 'x' })).status).toBe(400)
    expect((await call('', { repo: REPO, title: 'x', text: 'x'.repeat(2 ** 20) })).status).toBe(413)
    expect((await call('/7')).status).toBe(404)
    expect((await call('/1e3')).status).toBe(404)
    expect(kiln.store.list()).toEqual([])
  })

  it('takes nothing that another site could send without asking', async () => {
    expect((await call('', { repo: REPO, title: 'x', text: '' }, 'text/plain')).status).toBe(415)
    expect(kiln.store.list()).toEqual([])
  })

  it('says how to set up a factory when there is none', async () => {
    const bare = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, user: 'lawrence' } })
    const res = await fetch(`${bare.url}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: REPO, title: 'x', text: '' }),
    })
    expect(res.status).toBe(409)
    expect(((await res.json()) as { error: string }).error).toContain('config.json')
    await bare.close()
  })
})
