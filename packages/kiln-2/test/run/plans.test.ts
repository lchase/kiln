import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRedactor } from '../../src/redact.js'
import { asksOf, stepsOf, type FolderFile, type TicketPlan } from '../../src/plan.js'
import { approvePlan, endPlan, limitPlan, pausePlan, planEvents, resumePlan } from '../../src/run/plans.js'
import type { TaskRunner } from '../../src/run/runner.js'
import { addTicketFolder } from '../../src/sources/folder.js'
import { TaskStore } from '../../src/store.js'
import { EXAMPLES } from '../factory/helpers.js'
import { REPO as KILN_REPO, setup, until } from './setup.js'
import { layOut } from '../../ui/lib/plan-graph.js'

const REPO = 'me/app'
const file = (name: string, text: string): FolderFile => ({ name, text })

describe('approving a plan', () => {
  let store: TaskStore
  const wake = vi.fn()
  const runner = { factoryFor: () => ({ name: 'w' }), wake } as unknown as TaskRunner
  beforeEach(() => {
    wake.mockClear()
    store = new TaskStore(':memory:', createRedactor({}))
  })
  afterEach(() => store.close())

  const add = (...files: FolderFile[]) => addTicketFolder(REPO, { name: 'export', files }, store).plan
  const approve = (id: number) => approvePlan(id, { seen: store.plan(id)!.updatedAt, by: 'lawrence' }, { store, runner })
  const steps = (id: number) => stepsOf(store.plan(id)!, Object.fromEntries(store.list().map((task) => [task.dedupeKey, task]))).map(({ tickets, outside }) => [...tickets.map((ticket) => ticket.file), ...outside])
  const outside = () => store.add({ source: 'github', dedupeKey: 'github:me/app#5', repo: REPO, title: 'Before', text: '', workflow: 'w' }).task

  it('puts what the plan did before what its tasks did at the same moment', () => {
    const at = '2026-01-01T00:00:00.000Z'
    const plan = { tickets: [{ key: 'k' }], log: [{ at, by: 'lawrence', what: 'was approved' }] } as unknown as TicketPlan
    const tasks = { byKey: () => ({ id: 1, title: 'A' }), history: () => [{ type: 'state', to: 'running', at }] } as unknown as TaskStore
    expect(planEvents(plan, tasks).map(({ text }) => text)).toEqual(['Started', 'The plan was approved'])
  })

  it('makes the tasks in the order they can start', () => {
    const { id } = add(file('01-last.md', 'Blocked by: 02, 03'), file('02-middle.md', 'Blocked by: 03'), file('03-first.md', 'Blocked by: none'))
    expect(steps(id)).toEqual([['03-first.md'], ['02-middle.md'], ['01-last.md']])
    approve(id)
    expect(store.list().map(({ title, state }) => [title, state])).toEqual([['First', 'queued'], ['Middle', 'blocked'], ['Last', 'blocked']])
    expect(wake).toHaveBeenCalledOnce()
  })

  it('waits for work outside the plan, unless that is done', () => {
    const { id } = add(file('01-a.md', 'Blocked by: none'))
    const task = outside()
    const { id: second } = addTicketFolder(REPO, { name: 'other', files: [file('07-b.md', 'Blocked by: #5')] }, store).plan
    expect(steps(second)).toEqual([['github:me/app#5'], ['07-b.md']])
    store.record(task.id, { state: 'done' })
    expect(steps(second)).toEqual([['07-b.md']])
    approve(second)
    expect(store.list()[1]).toMatchObject({ title: 'B', state: 'queued', blockedBy: [] })
    expect(store.plan(id)?.approved).toBeUndefined()
  })

  it('keeps a task that Kiln already has', () => {
    const { id, tickets } = add(file('01-a.md', 'Blocked by: none'), file('02-b.md', 'Blocked by: 01'))
    store.add({ source: 'markdown', dedupeKey: tickets[0]!.key, repo: REPO, title: 'A', text: 'mine', workflow: 'w' })
    approve(id)
    expect(store.list().map(({ title, text }) => [title, text])).toEqual([['A', 'mine'], ['B', 'Blocked by: 01']])
  })

  it('holds a plan whose own first ticket was cancelled before', () => {
    const { id, tickets } = add(file('01-a.md', 'Blocked by: none'), file('02-b.md', 'Blocked by: 01'))
    const { task } = store.add({ source: 'markdown', dedupeKey: tickets[0]!.key, repo: REPO, title: 'A', text: '', workflow: 'w' })
    store.record(task.id, { state: 'cancelled' })
    expect(() => approve(id)).toThrow("1 ticket's order isn't clear")
    expect(store.list()).toHaveLength(1)
  })

  it('tells the approval before the start of a task in the same millisecond', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-02T03:04:05.678Z') })
    try {
      const { id } = add(file('01-a.md', 'Blocked by: none'))
      approve(id)
      store.record(store.list()[0]!.id, { state: 'running' })
      expect(planEvents(store.plan(id)!, store).map(({ text }) => text)).toEqual(['Started', 'The plan was approved'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves all of it or nothing', () => {
    const { id } = add(file('01-a.md', 'Blocked by: none'))
    const good = { source: 'markdown', dedupeKey: 'x', repo: REPO, title: 'A', text: '', workflow: 'w' }
    expect(() => store.approvePlan(id, { by: 'lawrence' }, [good, { ...good, dedupeKey: 'y', title: undefined as never }])).toThrow()
    expect(store.list()).toEqual([])
    expect(store.plan(id)?.approved).toBeUndefined()
  })

  it('draws each step as a column, without lines that others imply', () => {
    const plan = add(file('01-a.md', 'Blocked by: none'), file('02-b.md', 'Blocked by: 01'), file('03-c.md', 'Blocked by: 01, 02'))
    const [a, b, c] = plan.tickets.map(({ key }) => key)
    const { places, lines } = layOut(stepsOf(plan, {}), (key) => plan.tickets.find((ticket) => ticket.key === key)?.blockedBy ?? [])
    expect(new Set([...places.values()].map(({ x }) => x)).size).toBe(3)
    expect(lines.map(({ from, to }) => [from, to])).toEqual([[a, b], [b, c]])
    const withRelease = layOut(stepsOf(plan, {}), (key) => plan.tickets.find((ticket) => ticket.key === key)?.blockedBy ?? [], (from, to) => from === a && to === c)
    expect(withRelease.lines.map(({ from, to }) => [from, to])).toEqual([[a, b], [a, c], [b, c]])
  })

  it('leads a long line past the boxes between', () => {
    const plan = add(file('01-a.md', 'Blocked by: none'), file('02-b.md', 'Blocked by: 01'), file('03-c.md', 'Blocked by: none'), file('04-d.md', 'Blocked by: 02, 03'))
    const [, b, c, d] = plan.tickets.map(({ key }) => key)
    const { places, lines } = layOut(stepsOf(plan, {}), (key) => plan.tickets.find((ticket) => ticket.key === key)?.blockedBy ?? [])
    const box = places.get(b!)!
    const passes = Number(/,([\d.]+) H/.exec(lines.find(({ from, to }) => from === c && to === d)!.path)![1])
    expect(passes < box.y || passes > box.y + 60).toBe(true)
  })
})

describe('running a plan', () => {
  const PLAN = { steps: ['Do it'] }
  let k: ReturnType<typeof setup>
  afterEach(() => {
    k.runner.close()
    k.store.close()
  })
  const start = (spendLimit?: number) => {
    k = setup({ plan: [PLAN], build: ['Built it.'] }, {}, path.join(EXAMPLES, 'simple'))
    k.withoutApproval()
    const { plan } = addTicketFolder(KILN_REPO, { name: 'export', files: [file('01-a.md', 'Blocked by: none'), file('02-b.md', 'Blocked by: 01'), file('03-c.md', 'Blocked by: none')] }, k.store)
    approvePlan(plan.id, { seen: plan.updatedAt, by: 'lawrence', spendLimit }, { store: k.store, runner: k.runner })
  }
  const visits = (id: number) => k.store.history(id).flatMap((entry) => (entry.type === 'visit.started' ? [entry.visit] : []))
  const plan = () => k.store.plan(1)!

  it('lets a stage finish after a pause, and goes on later, also after a restart', async () => {
    start()
    await until(() => visits(1).length === 1 && visits(2).length === 1)
    pausePlan(1, 'lawrence', k.store)
    // Work outside the plan goes on.
    const other = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect([1, 2].map((id) => [visits(id), k.store.get(id)?.state])).toEqual([[['plan#1'], 'queued'], [['plan#1'], 'queued']])
    expect(k.store.get(1)?.reason).toBe('The plan "Export" is paused')
    expect(visits(other)).toEqual(['plan#1', 'build#1'])
    expect(() => pausePlan(1, 'lawrence', k.store)).toThrow('paused already')

    k.runner.close()
    const next = k.newRunner()
    next.wake()
    await next.idle()
    expect(visits(1)).toEqual(['plan#1'])
    resumePlan(1, 'lawrence', k.store)
    next.wake()
    await next.idle()
    next.close()
    expect(visits(1)).toEqual(['plan#1', 'build#1'])
    expect(k.store.get(1)?.state).toBe('done')
  })

  it('starts nothing new at the spending limit, until that is raised', async () => {
    start(1)
    await until(() => visits(1).length === 1)
    k.store.record(1, { events: [{ type: 'visit.failed', visit: 'earlier#1', reason: '', usage: { tokens: 1, usd: 1.5 } }] })
    await k.runner.idle()
    expect(plan().paused).toMatchObject({ why: 'limit' })
    expect(asksOf(plan(), { unclear: [], loops: [] })).toBe('This plan reached its spending limit')
    expect(() => resumePlan(1, 'lawrence', k.store)).toThrow('Raise the limit')
    limitPlan(1, 1.2, 'lawrence', k.store)
    expect(plan().paused).toMatchObject({ why: 'limit' })
    limitPlan(1, 5, 'lawrence', k.store)
    expect(plan()).toMatchObject({ spendLimit: 5 })
    expect(plan().paused).toBeUndefined()
    limitPlan(1, undefined, 'lawrence', k.store)
    expect(plan().spendLimit).toBeUndefined()
    expect(planEvents(plan(), k.store).map(({ text }) => text)).toContain('The plan reached its limit')
  })

  it('asks for no more money once everything is done', async () => {
    start(1)
    await until(() => visits(1).length === 1)
    k.store.record(1, { events: [{ type: 'visit.failed', visit: 'earlier#1', reason: '', usage: { tokens: 1, usd: 1.5 } }] })
    await k.runner.idle()
    expect(plan().paused).toMatchObject({ why: 'limit' })
    for (const { id } of k.store.list()) k.store.record(id, { state: 'done' })
    k.runner.wake()
    k.runner.wake()
    expect(plan().paused).toBeUndefined()
    expect(asksOf(plan(), { unclear: [], loops: [] })).toBeUndefined()
    expect(plan().log?.map(({ what }) => what)).toEqual(['was approved', 'reached its limit', 'has nothing left to do, so it is no longer paused'])
  })

  it('ends what has no pull request, and leaves the rest', async () => {
    start()
    await until(() => visits(1).length === 1 && visits(2).length === 1)
    k.store.record(2, { pullRequest: 'https://github.com/me/app/pull/1' })
    endPlan(1, 'lawrence', k.store)
    k.runner.wake()
    await k.runner.idle()
    const states = ['01-a.md', '02-b.md', '03-c.md'].map((name) => k.store.byKey(plan().tickets.find((ticket) => ticket.file === name)!.key)!).map(({ id, state }) => [id, state])
    expect(states.filter(([id]) => id !== 2).map(([, state]) => state)).toEqual(['cancelled', 'cancelled'])
    expect(visits(2)).toEqual(['plan#1', 'build#1'])
    expect(() => pausePlan(1, 'lawrence', k.store)).toThrow('was ended')
    expect(planEvents(plan(), k.store).at(-1)).toMatchObject({ text: 'The plan was approved', by: 'lawrence' })
  })

  it('builds each ticket in its own repository, one after the merge of the other', async () => {
    k = setup({ plan: [PLAN], build: ['Built it.'] }, {}, path.join(EXAMPLES, 'simple'))
    k.withoutApproval()
    const web = path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-web-')), 'web')
    cpSync(k.repo, web, { recursive: true })
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: web, encoding: 'utf8' }).trim()
    git('commit', '--quiet', '--allow-empty', '-m', 'web')
    const factoryFile = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(factoryFile, readFileSync(factoryFile, 'utf8').replace('name: your-repo }', 'name: your-repo }\n  - { owner: your-name, name: web }'))
    k.runner.close()
    const runner = k.newRunner({ repos: { [KILN_REPO]: k.repo, 'your-name/web': web } })

    const { repositories } = runner.factory()
    const files = [file('01-api.md', 'Blocked by: none'), file('02-web.md', 'Repo: web\nBlocked by: 01')]
    const { plan } = addTicketFolder(KILN_REPO, { name: 'export', files }, k.store, { repositories })
    approvePlan(plan.id, { seen: plan.updatedAt, by: 'lawrence' }, { store: k.store, runner })
    expect(k.store.get(2)).toMatchObject({ repo: 'your-name/web', state: 'blocked' })
    await until(() => k.store.get(2)?.state === 'done')
    await runner.idle()
    expect(k.store.get(1)?.state).toBe('done')
    expect(k.store.get(2)?.baseCommit).toBe(git('rev-parse', 'HEAD'))
    expect(k.store.get(1)?.baseCommit).toBe(k.git('rev-parse', 'HEAD'))
    runner.close()
  })
})
