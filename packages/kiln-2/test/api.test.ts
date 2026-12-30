import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from '../src/server.js'
import { Intake } from '../src/sources/intake.js'
import { FAKE_YAK, REPO, setup, until } from './run/setup.js'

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

  const call = async (target: string, body?: unknown, type = 'application/json') => {
    const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) }
    const res = await fetch(`${server.url}/api/tasks${target}`, init)
    return { status: res.status, body: (await res.json()) as Record<string, any> }
  }

  it('adds a task, runs it, and shows its history', async () => {
    const added = await call('', { repo: REPO, title: 'Fix export', text: 'It does nothing.' })
    expect(added).toMatchObject({ status: 201, body: { task: { id: 1, workflow: 'Simple', source: 'manual' } } })
    await kiln.runner.idle()

    expect((await call('')).body.tasks).toMatchObject([{ id: 1, state: 'waiting' }])
    const { task, history, stages } = (await call('/1')).body
    expect(stages.map(({ name }: { name: string }) => name)).toEqual(['plan', 'build'])
    expect(task.reason).toBe('Is this plan right?')
    expect(history.at(-1)).toMatchObject({ type: 'state', to: 'waiting' })

    expect((await call('/1/cancel', {})).body.task.state).toBe('cancelled')
    expect(await call('/1/cancel', {})).toMatchObject({ status: 409, body: { error: 'Task 1 is already cancelled' } })
  })

  it('lists the versions of the factory, what changed between two, and gives them names', async () => {
    const versions = async (target = '', body?: unknown) => {
      const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      const res = await fetch(`${server.url}/api/versions${target}`, init)
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    const file = path.join(kiln.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('model: sonnet', 'model: haiku'))

    const [first, second] = (await versions()).body.versions
    expect(first).toMatchObject({ unfinished: 1, since: kiln.store.history(1).find((entry) => entry.type === 'state')!.at })
    expect(second).toMatchObject({ isCurrent: true, before: first.version, changes: [{ text: 'Plan: haiku instead of sonnet' }] })
    const between = `/change?from=${first.version}&to=${second.version}`
    expect((await versions(between)).body.files).toMatchObject([{ name: 'factory.yaml', added: 1, removed: 1 }])
    expect((await versions(`${between}&file=factory.yaml`)).body.text).toContain('+  model: haiku')
    expect((await versions(`${between}&file=stages/plan.md`)).status).toBe(404)
    expect((await versions('/change?from=..&to=..')).status).toBe(404)

    expect((await versions('/name', { version: first.version, name: ' Sonnet plans ' })).body.versions[0].name).toBe('Sonnet plans')
    expect((await versions('/name', { version: first.version, name: '' })).body.versions[0]).not.toHaveProperty('name')
    expect((await versions('/name', { version: 'x', name: 'y' })).status).toBe(404)
    expect((await versions('/name', { version: first.version, name: 'x'.repeat(81) })).status).toBe(400)
  })

  it('makes, changes and removes sets of past tasks', async () => {
    const sets = async (target = '', body?: unknown) => {
      const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      const res = await fetch(`${server.url}/api/sets${target}`, init)
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    expect(await sets()).toMatchObject({ status: 200, body: { sets: [] } })
    expect(await sets('', { name: ' Small fixes ' })).toMatchObject({ status: 200, body: { sets: [{ id: 1, name: 'Small fixes', tasks: [] }] } })
    expect(await sets('', { name: 'small fixes' })).toMatchObject({ status: 409, body: { error: 'There is already a set called small fixes' } })
    expect((await sets('', {})).status).toBe(400)
    expect((await sets('/1/name', { name: 'Big ones' })).body.sets[0].name).toBe('Big ones')
    expect((await sets('/1/add', { tasks: [7] })).body.refused).toEqual([{ id: 7, title: 'Task 7', why: 'There is no such task' }])
    expect((await sets('/1/add', { tasks: [] })).status).toBe(400)
    expect((await sets('/1/take-out', { tasks: [7] })).status).toBe(200)
    expect((await sets('/2/remove', {})).status).toBe(404)
    expect((await sets('/1/other', {})).status).toBe(404)
    expect(await sets('/1/remove', {})).toMatchObject({ status: 200, body: { sets: [] } })
  })

  it("notes that undoing merged work wasn't Kiln's fault", async () => {
    const { id } = kiln.store.add({ source: 'manual', dedupeKey: 'x', repo: REPO, title: 'Fix export', text: '', workflow: 'w', blockedBy: ['github:x/y#1'] }).task
    expect(await call(`/${id}/undone`, { excused: true })).toMatchObject({ status: 409, body: { error: `The work of task ${id} wasn't undone` } })
    kiln.store.record(id, { state: 'done', events: [{ type: 'pull_request.merged' }, { type: 'pull_request.looked_back', undone: { how: 'rewritten' }, isFinal: true }] })
    expect((await call(`/${id}/undone`, { excused: 'yes' })).status).toBe(400)
    expect((await call(`/${id}/undone`, { excused: true })).status).toBe(200)
    expect((await call(`/${id}`)).body.record.afterwards).toEqual({ undone: { how: 'rewritten' }, isExcused: true, isFinal: true })
    expect(kiln.store.history(id).at(-1)).toMatchObject({ type: 'undone.excused', by: 'lawrence' })
  })

  it('adds a markdown file once', async () => {
    const file = { name: '01-fix-export.md', text: '# 01: Fix export\n\n**Blocked by:** None\n' }
    expect(await call('', { repo: REPO, file })).toMatchObject({ status: 201, body: { result: 'added', task: { id: 1, title: '01: Fix export', source: 'markdown' } } })
    await kiln.runner.idle()
    expect(await call('', { repo: REPO, file })).toMatchObject({ status: 200, body: { result: 'already added', task: { id: 1 } } })
    expect(await call('', { repo: REPO, file: { ...file, text: 'Blocked by: 02' } })).toMatchObject({ status: 422, body: { error: expect.stringContaining('blocked by 02') } })
    expect(await call('', { repo: 'other/repo', file })).toMatchObject({ status: 422 })
    expect((await call('', { repo: REPO, file: { name: 'a.md' } })).status).toBe(400)
    expect(kiln.store.list()).toHaveLength(1)
  })

  it('has a markdown file wait for another one, and refuses what it can not place', async () => {
    const add = (name: string, text: string) => call('', { repo: REPO, file: { name, text } })
    await add('01-set-up-export.md', '# Set up export')
    const second = await add('02-fix-export.md', '# Fix export, fast\n\nBlocked by: 01')
    expect(second.body).toMatchObject({ result: 'added', task: { state: 'blocked', reason: 'It waits for 01-set-up-export.md' } })
    expect((await call('/2')).body.waitsFor).toMatchObject([{ name: '01-set-up-export.md', task: { id: 1, title: 'Set up export' } }])
    for (const words of ['01-set-up-export.md, 2', '- [Set up export](01-set-up-export.md)\n- 02: Fix export, fast (all of it)', 'Fix export, fast', '`issues/02-fix-export.md` and ticket 01']) {
      const { body } = await add(`${words.length}-more.md`, `Blocked by:\n\n${words.startsWith('-') ? words : `- ${words}`}`)
      expect(body.task.blockedBy, words).toHaveLength(words === 'Fix export, fast' ? 1 : 2)
    }
    expect((await add('09-x.md', 'Blocked by: 2 other things')).body.error).toContain('Kiln has no task for that')
    expect((await add('10-x.md', 'Blocked by #77')).status).toBe(422)
    expect((await add('11-x.md', 'Blocked by: 01, the new server')).status).toBe(422)

    // A file that still waits can be changed.
    const loop = await add('02-fix-export.md', `# Fix export, fast\n\nBlocked by: 16-more.md`)
    expect(loop).toMatchObject({ status: 422, body: { error: 'These wait for each other, so none of them can start: 02-fix-export.md → 16-more.md → 02-fix-export.md' } })
    expect((await add('02-fix-export.md', '# Fix export, fast\n\nBlocked by: none')).body).toMatchObject({ result: 'checked again', task: { id: 2, blockedBy: [] } })
    await kiln.runner.idle()
    expect(kiln.store.get(2)).toMatchObject({ state: 'waiting', reason: 'Is this plan right?' })
  })

  it('saves a folder of tickets as a plan, starts nothing, and removes it', async () => {
    const plans = async (target = '', body?: unknown) => {
      const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      const res = await fetch(`${server.url}/api/plans${target}`, init)
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    const files = [{ name: '02-b.md', text: 'Blocked by: 01, #5' }, { name: '01-a.md', text: '# First' }]
    kiln.store.add({ source: 'github', dedupeKey: `github:${REPO}#5`, repo: REPO, title: 'An issue', text: '', workflow: 'w', blockedBy: ['github:x/y#1'] })
    expect(await plans('', { repo: REPO, folder: 'export', files })).toMatchObject({ status: 201, body: { result: 'added', plan: { id: 1, title: 'Export' } } })
    expect(await plans('', { repo: REPO, folder: 'export', files })).toMatchObject({ status: 200, body: { result: 'already added' } })
    expect((await plans()).body.plans).toMatchObject([{ id: 1, title: 'Export', repo: REPO, tickets: 2, isApproved: false }])
    const { plan, tasks } = (await plans('/1')).body
    expect(plan.tickets[1].blockedBy).toEqual([plan.tickets[0].key, `github:${REPO}#5`])
    expect(tasks).toEqual({ [`github:${REPO}#5`]: { id: 1, title: 'An issue', state: 'blocked', reason: 'It waits for x/y#1' } })
    expect(kiln.store.list()).toHaveLength(1)

    expect((await plans()).body.plans[0].asks).toBe("1 ticket's order isn't clear")
    const [first, second] = plan.tickets.map(({ key }: { key: string }) => key)
    expect((await plans('/1/waits-for-nothing', { ticket: second, is: true })).body.error).toContain('says itself what it waits for')
    expect((await plans('/1/waits-for-nothing', { ticket: 'x', is: true })).status).toBe(404)
    expect((await plans('/1/waits-for-nothing', { ticket: first })).status).toBe(400)
    expect((await plans('/1/waits-for-nothing', { ticket: first, is: true })).body.order).toEqual({ unclear: [], loops: [] })
    expect((await plans()).body.plans[0].asks).toBe('Can Kiln start this plan?')
    expect((await plans('/1/later', {})).status).toBe(200)
    expect((await plans()).body.plans[0].asks).toBeUndefined()
    expect((await plans('/1/waits-for-nothing', { ticket: first, is: false })).body.order.unclear).toHaveLength(1)
    expect(await plans('/1/check', {})).toMatchObject({ status: 409, body: { error: expect.stringContaining('Add the folder again') } })

    expect((await plans('', { repo: 'other/repo', folder: 'export', files })).status).toBe(422)
    expect((await plans('', { repo: REPO, folder: 'export', files: [] })).body.error).toContain('has no tickets')
    expect((await plans('', { repo: REPO, files })).status).toBe(400)
    expect((await plans('/2')).status).toBe(404)

    // A folder that Kiln can read itself is checked again without adding it, also when every file has another name now.
    const folder = path.join(kiln.home, 'export')
    mkdirSync(folder)
    writeFileSync(path.join(folder, '03-c.md'), 'Blocked by: none')
    expect((await plans('', { repo: REPO, folder: 'export', files, path: folder })).body).toMatchObject({ result: 'already added', plan: { id: 1, path: folder } })
    expect((await plans('/1/check', {})).body).toMatchObject({ order: { unclear: [], loops: [] }, plan: { id: 1, tickets: [{ file: '03-c.md' }] } })
    rmSync(folder, { recursive: true })
    expect(await plans('/1/check', {})).toMatchObject({ status: 422, body: { error: `There is no folder ${folder} any more` } })
    expect((await plans('/1/remove', {})).status).toBe(200)
    expect((await plans()).body.plans).toEqual([])
  })

  it('starts a small and clear folder by itself where you allow that, and asks about any other', async () => {
    const own = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, runner: kiln.runner, startFoldersUpTo: 2, user: 'lawrence' } })
    const plans = async (target = '', body?: unknown) => {
      const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      return (await (await fetch(`${own.url}/api/plans${target}`, init)).json()) as Record<string, any>
    }
    const add = (folder: string, ...texts: string[]) => plans('', { repo: REPO, folder, files: texts.map((text, at) => ({ name: `0${at + 1}-${folder}-${at}.md`, text })) })
    const clear = ['Blocked by: none', 'Blocked by: 01']
    try {
      expect(await add('small', ...clear)).toMatchObject({ result: 'added', plan: { approved: { by: 'Kiln', byItself: true } } })
      expect(kiln.store.list()).toHaveLength(2)
      expect((await plans()).plans).toMatchObject([{ isApproved: true, startedAlone: expect.any(String) }])
      expect(await plans('/1/approve', { seen: 'x' })).toMatchObject({ error: 'This plan started by itself already' })
      await plans('/1/seen', {})
      expect((await plans()).plans[0].startedAlone).toBeUndefined()

      expect((await add('large', ...clear, 'Blocked by: 02')).plan).toMatchObject({ start: { asks: 'It has 3 tickets, and plans start by themselves with up to 2.' } })
      expect((await add('vague', 'No word')).plan.approved).toBeUndefined()
      expect((await plans()).plans.map(({ asks }: { asks?: string }) => asks)).toEqual([undefined, 'Can Kiln start this plan?', "1 ticket's order isn't clear"])
      // Once you put it aside, only you start it.
      await plans('/3/later', {})
      expect((await add('vague', 'Blocked by: none')).plan).toMatchObject({ id: 3, start: { byYou: true } })
      expect((await add('vague', 'Blocked by: none', 'Blocked by: 01')).plan.approved).toBeUndefined()
      expect(kiln.store.list()).toHaveLength(2)
    } finally {
      await own.close()
    }
  })

  it('starts a plan only as you saw it, and only once', async () => {
    const plans = async (target: string, body: unknown) => {
      const res = await fetch(`${server.url}/api/plans${target}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    const files = [{ name: '02-b.md', text: 'Blocked by: 01' }, { name: '01-a.md', text: '# First' }]
    const { plan } = (await plans('', { repo: REPO, folder: 'export', files })).body
    expect(await plans('/1/approve', { seen: plan.updatedAt })).toMatchObject({ status: 409, body: { error: expect.stringContaining("order isn't clear") } })
    const { updatedAt } = (await plans('/1/waits-for-nothing', { ticket: plan.tickets[0].key, is: true })).body.plan
    expect((await plans('/1/approve', {})).status).toBe(400)
    expect(await plans('/1/check-tickets', {})).toMatchObject({ status: 409, body: { error: expect.stringContaining("doesn't start with a stage") } })
    expect(await plans('/1/approve', { seen: 'before' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('has changed') } })
    expect(kiln.store.list()).toEqual([])

    const { status, body } = await plans('/1/approve', { seen: updatedAt })
    expect(status).toBe(200)
    expect(body.plan.approved).toMatchObject({ by: 'lawrence' })
    expect(kiln.store.get(1)).toMatchObject({ title: 'First', source: 'markdown' })
    expect(kiln.store.get(2)).toMatchObject({ title: 'B', state: 'blocked', reason: 'It waits for 01-a.md' })
    expect((await plans('/1/approve', { seen: body.plan.updatedAt })).status).toBe(409)
    expect((await plans('/1/later', {})).status).toBe(409)
    expect((await plans('/1/pause', {})).body.plan.paused).toMatchObject({ why: 'you', by: 'lawrence' })
    expect((await plans('/1/pause', {})).status).toBe(409)
    expect((await plans('/1/go-on', {})).body.plan.paused).toBeUndefined()
    for (const usd of [0, -1, '5', undefined]) expect((await plans('/1/limit', { usd })).status).toBe(400)
    expect((await plans('/1/limit', { usd: 5 })).body.plan.spendLimit).toBe(5)
    expect((await plans('/1/limit', { usd: null })).body.plan.spendLimit).toBeUndefined()
    expect((await plans('/1/waits-for-nothing', { ticket: plan.tickets[0].key, is: false })).status).toBe(409)
    expect((await plans('', { repo: REPO, folder: 'export', files })).body).toMatchObject({ result: 'already added', plan: { approved: { by: 'lawrence' } } })
    const more = (await plans('', { repo: REPO, folder: 'export', files: [...files, { name: '03-c.md', text: 'No word' }] })).body
    expect(more).toMatchObject({ result: 'changed', plan: { tickets: [{ file: '01-a.md' }, { file: '02-b.md' }], next: { tickets: [{}, {}, { file: '03-c.md' }] } } })
    const seen = more.plan.next.at
    expect(kiln.store.list()).toHaveLength(2)
    expect((await plans('/1/take-over', { seen })).body.error).toContain("order isn't clear")
    expect((await plans('/1/waits-for-nothing', { ticket: more.plan.next.tickets[2].key, is: true })).body.changes.order.unclear).toEqual([])
    expect((await plans('/1/take-over', {})).status).toBe(400)
    expect((await plans('/1/take-over', { seen: 'before' })).status).toBe(409)
    expect((await plans('/1/take-over', { seen })).body).toMatchObject({ plan: { tickets: [{}, {}, { file: '03-c.md' }] } })
    expect(kiln.store.list()).toHaveLength(3)
    expect((await plans('/1/leave-changes', {})).status).toBe(409)
    expect((await plans('/1/lost', { blocker: 'x', answer: 'maybe' })).status).toBe(400)
    expect((await plans('/1/lost', { blocker: 'x', answer: 'cancel' })).status).toBe(409)
    expect((await plans('/1/released', { blocker: 'x', version: 1 })).status).toBe(400)
    expect((await plans('/1/released', { blocker: 'x', version: '1.4.0' })).status).toBe(409)
  })

  it('gives what a task changed, one file at a time', async () => {
    const file = path.join(kiln.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('start: { to: plan }', 'start: { to: build }'))
    kiln.runner = kiln.newRunner({ command: FAKE_YAK })
    await server.close()
    server = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, runner: kiln.runner, user: 'lawrence' } })
    expect((await call('', { repo: REPO, title: 'Fix export', text: '' })).status).toBe(201)
    await until(() => existsSync(path.join(kiln.worktree(1), 'child.pid')))
    writeFileSync(path.join(kiln.worktree(1), 'release'), '')
    await kiln.runner.idle()
    const { files, risk } = (await call('/1/changes')).body
    expect(risk.level).toBe('low')
    expect(files.length).toBeGreaterThan(0)
    expect((await call(`/1/changes?file=${encodeURIComponent(files[0].name)}`)).body.text).toMatch(/^@@ /)
    expect((await call('/1/changes?file=../config.json')).status).toBe(404)
    expect((await call(`/1/activity?${new URLSearchParams({ visit: 'build#1' })}`)).body).toMatchObject({ lines: [], left: 0 })
    expect((await call('/1/activity?visit=../build')).status).toBe(404)
    expect((await call('/1/main')).body.news).toEqual({ branch: 'trunk', commits: 0, conflicts: [] })
  })

  it('answers an approval once, also from two windows at the same time', async () => {
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    const approve = { approval: 'plan#1/plan_ok', answer: 'approve' }
    expect((await call('/1/answer', { approval: 'plan#1/plan_ok', answer: 'maybe' })).status).toBe(400)
    expect(await call('/1/answer', { ...approve, answer: 'reject', note: ' ' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('why') } })
    expect((await call('/1/answer', { ...approve, answer: 'revise' })).status).toBe(400)
    expect((await call('/1/answer', { ...approve, approval: 'other#1/ok' })).status).toBe(409)

    const both = await Promise.all([call('/1/answer', approve), call('/1/answer', approve)])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    expect(both.find(({ status }) => status === 409)?.body.error).toBe('lawrence already approved this')
    await kiln.runner.idle()
    const { history } = (await call('/1')).body
    expect(history.filter((e: { type: string }) => e.type === 'approval.answered')).toMatchObject([{ by: 'lawrence' }])
    expect(history.filter((e: { visit?: string; type: string }) => e.type === 'visit.started' && e.visit === 'build#1')).toHaveLength(1)
  })

  it("answers an agent's question once, and says what is wrong with a request", async () => {
    const ask = { question: { text: 'CSV or JSON?', options: ['CSV', 'JSON'] } }
    writeFileSync(path.join(kiln.repo, 'test', 'fixtures', 'plan', 'work.json'), JSON.stringify([{ output: ask }]))
    kiln.git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-am', 'a question')
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    const reply = { question: 'plan#1', answer: ' TOML ' }
    expect((await call('/1/reply', { ...reply, answer: ' ' })).status).toBe(400)
    expect((await call('/1/reply', { ...reply, question: 'build#1' })).status).toBe(409)
    const both = await Promise.all([call('/1/reply', reply), call('/1/reply', reply)])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    expect((await call('/1')).body.history).toContainEqual(expect.objectContaining({ type: 'question.answered', answer: 'TOML', by: 'lawrence' }))
    await kiln.runner.idle()
  })

  it('says what is wrong with sending a ticket on', async () => {
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    expect((await call('/1/accept-ticket', {})).status).toBe(400)
    expect(await call('/1/accept-ticket', { visit: 'plan#1' })).toMatchObject({ status: 409, body: { error: expect.stringContaining("doesn't wait for its ticket") } })
  })

  it('tries a failed task again, once, and says what is wrong with a request', async () => {
    writeFileSync(path.join(kiln.repo, 'test', 'fixtures', 'plan', 'work.json'), JSON.stringify([{ output: 'none' }]))
    kiln.git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-am', 'a wrong plan')
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    const { task, help } = (await call('/1')).body
    expect(task.state).toBe('failed')
    expect(help).toEqual({ visit: 'plan#1', canRetry: true, hasNextAgent: true, canAddRounds: false })

    expect((await call('/1/retry', {})).status).toBe(400)
    expect((await call('/1/retry', { position: task.position, rounds: 11 })).status).toBe(400)
    expect(await call('/1/retry', { position: task.position, rounds: 2 })).toMatchObject({ status: 409, body: { error: "task 1 isn't stuck at a limit" } })
    const retry = { position: task.position, note: ' ' }
    const both = await Promise.all([call('/1/retry', retry), call('/1/retry', retry)])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    await kiln.runner.idle()
    const { history } = (await call('/1')).body
    expect(history.filter((e: { type: string }) => e.type === 'retried')).toMatchObject([{ visit: 'plan#1', by: 'lawrence' }])
    expect((await call('/1/cancel', {})).body.task.state).toBe('cancelled')
  })

  it('only takes over and hands back an open pull request', async () => {
    await call('', { repo: REPO, title: 'Fix export', text: '' })
    await kiln.runner.idle()
    expect(await call('/1/take-over', {})).toMatchObject({ status: 409, body: { error: 'Task 1 has no open pull request to take over' } })
    expect(await call('/1/ready', {})).toMatchObject({ status: 400 })
    expect(await call('/1/ready', { ready: true })).toMatchObject({ status: 409, body: { error: expect.stringContaining("doesn't ask") } })
    expect(await call('/1/round', { asked: 1, answer: 'reject' })).toMatchObject({ status: 400 })
    expect(await call('/1/round', { asked: 1, answer: 'revise', note: ' ' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('"note"') } })
    expect(await call('/1/round', { asked: 1, answer: 'approve', replies: [{ comment: 1, reply: 'x' }] })).toMatchObject({ status: 409, body: { error: expect.stringContaining("doesn't ask") } })
    kiln.store.record(1, { state: 'in_review', pullRequest: `https://github.com/${REPO}/pull/1` })
    expect((await call('/1/hand-back', {})).status).toBe(409)
    expect(await call('/1/take-over', {})).toMatchObject({ status: 200, body: { task: { state: 'in_review', reason: expect.stringContaining('You took over') } } })
    expect((await call('/1/hand-back', {})).body.task).not.toHaveProperty('reason')
    expect((await call('/1')).body.history.slice(-3)).toMatchObject([{ type: 'state' }, { type: 'pull_request.handed_back', by: 'lawrence' }, { type: 'state' }])
  })

  it('sends every task, then each change, to an open page', async () => {
    await call('', { repo: REPO, title: 'Before', text: '' })
    await kiln.runner.idle()
    const res = await fetch(`${server.url}/api/events`)
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    const tasksUntil = async (done: (task: Record<string, any>) => boolean) => {
      for (;;) {
        const messages = text.split('\n\n').slice(0, -1).map((message) => JSON.parse(message.replace('data: ', '')))
        if (messages.flat().some(done)) return messages
        text += (await reader.read()).value ?? ''
      }
    }
    const [first] = await tasksUntil(() => true)
    expect(first).toMatchObject([{ id: 1, state: 'waiting', visit: 'plan#1', usage: { tokens: 15 } }])
    expect(first[0]).not.toHaveProperty('text')

    await call('', { repo: REPO, title: 'After', text: '' })
    const messages = await tasksUntil(({ id, state }) => id === 2 && state === 'waiting')
    expect(messages.slice(1).flat().map(({ id }) => id)).not.toContain(1)

    // Which check runs is in no history, and still reaches the page, and so does its end.
    kiln.store.setCurrentCheck(1, { visit: 'plan#1', command: 'npm test', place: { number: 1, of: 2 }, startedAt: '2026-12-27T10:00:00.000Z' })
    await tasksUntil(({ id, currentCheck }) => id === 1 && currentCheck?.command === 'npm test')
    kiln.store.setCurrentCheck(1, undefined)
    const all = await tasksUntil(() => text.trimEnd().split('\n\n').length >= messages.length + 2)
    expect(all.at(-1)).toMatchObject([{ id: 1 }])
    expect(all.at(-1)[0]).not.toHaveProperty('currentCheck')

    // So do GitHub's checks.
    kiln.store.setPullRequestChecks(1, { commit: 'c', all: [{ name: 'lint' }] })
    await tasksUntil(() => text.trimEnd().split('\n\n').length >= all.length + 1)
    await reader.cancel()
  })

  it('gives the whole workflow, for the page that draws it', async () => {
    const res = await fetch(`${server.url}/api/workflow`)
    expect(res.status).toBe(200)
    const { version, ways, ...rest } = (await res.json()) as Record<string, any>
    expect(rest).toEqual({ name: 'Simple', problems: [] })
    expect(version).toMatch(/^[0-9a-f]{16}$/)
    expect(ways).toMatchObject([{ key: 'start', automations: [], group: { start: [{ to: 'plan', how: 'always' }], stages: [{ name: 'plan', approvals: [{ question: 'Is this plan right?' }], prompt: expect.any(String) }, { name: 'build' }] } }])
  })

  it('tells the form which repositories and stages there are, or why there are none', async () => {
    const ask = async () => {
      const res = await fetch(`${server.url}/api/factory`)
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    expect(await ask()).toEqual({
      status: 200,
      body: {
        name: 'Simple',
        repositories: [REPO],
        stages: [
          { name: 'plan', worker: 'planner', approvals: [{ name: 'plan_ok', question: 'Is this plan right?' }], next: ['build'] },
          { name: 'build', worker: 'builder', approvals: [], next: ['end'] },
        ],
        problems: [],
      },
    })
    const file = path.join(kiln.factoryDir, 'factory.yaml')
    const good = readFileSync(file, 'utf8')
    writeFileSync(file, 'name: x\n')
    expect(await ask()).toMatchObject({ status: 200, body: { name: 'Simple', problems: [expect.stringContaining('factory.yaml')] } })
    writeFileSync(file, good.replace('name: Simple', 'name: Simple\nsecrets: [KEY]'))
    expect(await ask()).toMatchObject({ status: 422, body: { error: expect.stringContaining('secrets') } })
  })

  it('tells how full the Claude plan is, and goes on at once when asked', async () => {
    const read = async () => (await fetch(`${server.url}/api/limits`)).json()
    const goOn = (type = 'application/json') => fetch(`${server.url}/api/limits/go-on`, { method: 'POST', headers: { 'content-type': type }, body: '{}' })
    expect(await read()).toEqual({ windows: [] })
    expect((await goOn()).status).toBe(409)

    const later = new Date(Date.now() + 3_600_000).toISOString()
    const weekly = { limit: 'weekly' as const, used: 0.3, resetsAt: later }
    const known = { windows: [{ limit: '5-hour' as const, used: 1, resetsAt: later }, weekly], pause: { limit: '5-hour' as const, until: later } }
    kiln.store.savePlanLimits(known)
    expect(await read()).toEqual(known)
    expect((await goOn('text/plain')).status).toBe(415)
    expect((await goOn()).status).toBe(200)
    expect(await read()).toEqual({ windows: [weekly] })
  })

  it('tells the page what keeps agents from starting', async () => {
    const read = async () => (await fetch(`${server.url}/api/setup`)).json()
    expect(await read()).toEqual({ problems: [] })
    await server.close()
    const problems = [{ problem: "shuru isn't installed." }]
    const runner = kiln.newRunner({ checkSetup: async () => problems })
    runner.wake()
    await new Promise((resolve) => setImmediate(resolve))
    server = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, runner, user: 'lawrence' } })
    expect(await read()).toEqual({ problems })
    runner.close()
  })

  it('tells the page how the sources are doing', async () => {
    const ask = async (url: string) => (await (await fetch(`${url}/api/sources`)).json()) as { sources: unknown[] }
    expect(await ask(server.url)).toEqual({ sources: [] })

    const source = { name: 'made-up', title: 'Made up', ready: 'Everything', list: async () => ({ items: [], problems: ['One part is broken'] }), read: async () => undefined, blockersOf: async () => [] }
    const intake = new Intake({ store: kiln.store, runner: kiln.runner, sources: [{ source, newTasksPerDay: 3 }] })
    await intake.check()
    const withSource = await startServer({ port: 0, uiDir: kiln.home, api: { store: kiln.store, runner: kiln.runner, intake, user: 'lawrence' } })
    expect(await ask(withSource.url)).toMatchObject({ sources: [{ name: 'made-up', newTasksPerDay: 3, held: 0, problems: ['One part is broken'] }] })
    const pause = async (body: object, type = 'application/json') => {
      const res = await fetch(`${withSource.url}/api/automations/pause`, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }
    expect(await pause({ source: 'made-up', paused: true })).toMatchObject({ status: 200, body: { sources: [{ pausedAt: expect.any(String) }] } })
    expect(await pause({ source: 'made-up', paused: false })).toMatchObject({ status: 200, body: { sources: [expect.not.objectContaining({ pausedAt: expect.anything() })] } })
    expect((await pause({ source: 'made-up', automation: 'gone', paused: true })).status).toBe(404)
    expect((await pause({ source: 'made-up' })).status).toBe(400)
    expect((await pause({ source: 'made-up', paused: true }, 'text/plain')).status).toBe(415)

    const run = async (body: object) => {
      const res = await fetch(`${withSource.url}/api/automations/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }
    expect(await run({ automation: 'gone' })).toEqual({ status: 409, body: { error: 'There is no such schedule any more' } })
    expect((await run({})).status).toBe(400)
    const runNow = vi.spyOn(intake, 'runNow').mockImplementation(() => {})
    expect(await run({ automation: 'weekly' })).toMatchObject({ status: 200, body: { sources: [{ name: 'made-up' }] } })
    expect(runNow).toHaveBeenCalledWith('weekly')
    await withSource.close()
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
