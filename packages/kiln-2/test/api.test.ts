import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from '../src/server.js'
import { REPO, setup } from './run/setup.js'

describe('/api/tasks', () => {
  let kiln: ReturnType<typeof setup>
  let server: RunningServer
  beforeEach(async () => {
    kiln = setup({ plan: [{ steps: ['Do it'] }] })
    server = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, runner: kiln.runner } })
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
    const bare = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store } })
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
