import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRedactor } from '../../src/redact.js'
import { stepsOf, type FolderFile } from '../../src/plan.js'
import { approvePlan } from '../../src/run/plans.js'
import type { TaskRunner } from '../../src/run/runner.js'
import { addTicketFolder } from '../../src/sources/folder.js'
import { TaskStore } from '../../src/store.js'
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

  it('saves all of it or nothing', () => {
    const { id } = add(file('01-a.md', 'Blocked by: none'))
    const good = { source: 'markdown', dedupeKey: 'x', repo: REPO, title: 'A', text: '', workflow: 'w' }
    expect(() => store.approvePlan(id, 'lawrence', [good, { ...good, dedupeKey: 'y', title: undefined as never }])).toThrow()
    expect(store.list()).toEqual([])
    expect(store.plan(id)?.approved).toBeUndefined()
  })

  it('draws each step as a column, without lines that others imply', () => {
    const plan = add(file('01-a.md', 'Blocked by: none'), file('02-b.md', 'Blocked by: 01'), file('03-c.md', 'Blocked by: 01, 02'))
    const [a, b, c] = plan.tickets.map(({ key }) => key)
    const { places, lines } = layOut(stepsOf(plan, {}), (key) => plan.tickets.find((ticket) => ticket.key === key)?.blockedBy ?? [])
    expect(new Set([...places.values()].map(({ x }) => x)).size).toBe(3)
    expect(lines.map(({ from, to }) => [from, to])).toEqual([[a, b], [b, c]])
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
