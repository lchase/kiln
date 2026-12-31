import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Factory } from '../../src/factory/types.js'
import { createRedactor } from '../../src/redact.js'
import { BATCH, ProblemGrouping } from '../../src/run/grouping.js'
import type { AgentVisit } from '../../src/run/runner.js'
import type { VisitResult } from '../../src/run/visit.js'
import { startServer } from '../../src/server.js'
import { TaskStore, type PlanLimits } from '../../src/store.js'
import { setup, until } from './setup.js'

const REPO = 'me/app'
const usage = { tokens: 100, usd: 0.5 }
interface Groups {
  known?: { problem: string; findings: string[] }[]
  new?: { name: string; description?: string; findings: string[] }[]
}
const groups = ({ known = [], new: added = [] }: Groups): VisitResult => ({ status: 'finished', usage, output: { groups: { known, new: added.map((one) => ({ description: 'It goes wrong.', ...one })) } } })

describe('grouping what went wrong', () => {
  let store: TaskStore
  let dir: string
  let grouping: ProblemGrouping
  let limits: PlanLimits
  /** What each agent was given, and what it answers. */
  let seen: { visit: AgentVisit; findings: string; problems: string }[]
  let answers: (VisitResult | Error)[]
  let count: number

  const make = () =>
    new ProblemGrouping({
      store,
      dir: path.join(dir, 'groupings'),
      newest: () => ({ repositories: [{ owner: 'me', name: 'app', allow: ['example.com'], checkpoint: 'app' }] }) as unknown as Factory,
      planLimits: () => limits,
      runAgent: async (visit) => {
        const read = (name: string) => readFileSync(path.join(visit.worktree, name), 'utf8')
        seen.push({ visit, findings: read('findings.md'), problems: read('problems.md') })
        const answer = answers.shift()
        if (!answer) throw new Error('nothing to answer')
        if (answer instanceof Error) throw answer
        return answer
      },
      onEnd: () => {},
    })
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kiln2-grouping-'))
    store = new TaskStore(path.join(dir, 'kiln.db'), createRedactor({}))
    seen = []
    answers = []
    count = 0
    limits = { windows: [] }
    grouping = make()
  })
  afterEach(async () => {
    vi.useRealTimers()
    grouping.close()
    await grouping.idle()
    store.close()
  })

  /** A finished task in which the work went wrong for each of these reasons. */
  const work = (...reasons: string[]) => {
    count += 1
    const { id } = store.add({ source: 'manual', dedupeKey: `t${count}`, repo: REPO, title: `Task ${count}`, text: '', workflow: 'Simple' }).task
    store.record(id, { state: 'running', factoryVersion: 'v1' })
    for (const [n, reason] of reasons.entries()) store.record(id, { events: [{ type: 'visit.refused', visit: `build#${n + 1}`, reason, output: {} }, { type: 'visit.finished', visit: `build#${n + 1}`, output: {}, usage: { tokens: 10, usd: 1 } }] })
    store.record(id, { state: 'done' })
    return id
  }
  const group = async (...next: (VisitResult | Error)[]) => {
    answers.push(...next)
    grouping.start('me')
    await grouping.idle()
  }
  const names = () => grouping.now().problems.map(({ name, times }) => [name, times])

  it('puts new ones where they belong, and keeps the names', async () => {
    work('No test for the empty list')
    work('Wrong time zone', 'Tests lack the empty case')
    // The newest comes first.
    await group(groups({ new: [{ name: 'Empty lists are not tested', findings: ['f1', 'f3'] }, { name: 'Wrong time zone', findings: ['f2'] }] }))
    expect(names()).toEqual([['Empty lists are not tested', 2], ['Wrong time zone', 1]])
    expect(grouping.now()).toMatchObject({ left: 0, ended: 2, grouping: { state: 'done', placed: 3, added: 2, usage } })
    expect(grouping.now().problems[0]).toMatchObject({ standing: 'few', usage: { tokens: 20, usd: 2 }, tasks: [{ title: 'Task 2' }, { title: 'Task 1' }] })
    expect(seen[0]!.problems).toContain('none yet')
    expect(seen[0]!.visit).toMatchObject({ onlyReads: true, mayAsk: false, repository: { checkpoint: 'app', allow: [] } })

    work('Nobody checks what happens without entries')
    expect(grouping.now().left).toBe(1)
    await group(groups({ known: [{ problem: 'p1', findings: ['f1'] }] }))
    expect(names()).toEqual([['Empty lists are not tested', 3], ['Wrong time zone', 1]])
    expect(grouping.now().problems[0]!.standing).toBe('often')
    // It got only what is new, and knows what is in each problem.
    expect(seen[1]!.findings).toContain('without entries')
    expect(seen[1]!.findings).not.toContain('time zone')
    expect(seen[1]!.problems).toContain('## p1: Empty lists are not tested')
    expect(seen[1]!.problems).toContain('No test for the empty list')
    expect(readdirSync(path.join(dir, 'groupings'))).toEqual([])
  })

  it('takes each finding of a review for itself, with its part of the cost', async () => {
    const { id } = store.add({ source: 'manual', dedupeKey: 'review', repo: REPO, title: 'Export', text: '', workflow: 'Simple' }).task
    store.record(id, { state: 'running', factoryVersion: 'v1', events: [
      { type: 'visit.finished', visit: 'review#1', output: { review: { findings: [{ problem: 'No default' }, { problem: 'Too slow' }] } } },
      { type: 'visit.started', visit: 'build#2', runId: 'r', because: 'Review found two things' },
      { type: 'visit.finished', visit: 'review#2', output: {}, usage: { tokens: 10, usd: 3 } },
    ] })
    store.record(id, { state: 'done' })
    await group(groups({ new: [{ name: 'Slow', findings: ['f2'] }, { name: 'Defaults are missing', findings: ['f1'] }] }))
    expect(grouping.now().problems.map(({ name, usage: cost }) => [name, cost?.usd])).toEqual(expect.arrayContaining([['Slow', 1.5], ['Defaults are missing', 1.5]]))
  })

  it('leaves what the agent forgot or made up to the next time', async () => {
    work('One', 'Two')
    await group(groups({ known: [{ problem: 'p9', findings: ['f1'] }], new: [{ name: 'Two', findings: ['f2', 'f2', 'f7', 'x'] }, { name: 'Again', findings: ['f2'] }] }))
    expect(names()).toEqual([['Two', 1]])
    expect(grouping.now()).toMatchObject({ left: 1, grouping: { state: 'done', placed: 1, added: 1 } })
    // Another one of the same name is the same.
    await group(groups({ new: [{ name: 'two ', findings: ['f1'] }] }))
    expect(names()).toEqual([['Two', 2]])
    expect(() => grouping.start('me')).toThrow('nothing new')
  })

  it('keeps to what you say', async () => {
    work('A', 'B')
    work('C')
    await group(groups({ new: [{ name: 'All of it', findings: ['f1', 'f2', 'f3'] }] }))
    const { id } = grouping.now().problems[0]!
    const { findings } = grouping.details(id)!
    const own = grouping.move(id, [findings[0]!.key], 'Only C', 'me')
    expect(names()).toEqual([['All of it', 2], ['Only C', 1]])
    expect(grouping.details(own)!.findings).toMatchObject([{ by: 'me', setback: { reason: 'C' } }])
    expect(() => grouping.move(id, [findings[0]!.key], own, 'me')).toThrow('any more')
    expect(() => grouping.rename(own, 'all of it')).toThrow('already called')
    grouping.rename(own, 'Just C')
    grouping.setNone(id, true, 'me')
    work('D')
    await group(groups({ known: [{ problem: `p${id}`, findings: ['f1'] }] }))
    expect(seen[1]!.problems).toContain(`A person separated this from p${id}`)
    expect(seen[1]!.problems).toContain('no problem')
    expect(grouping.details(id)!.problem).toMatchObject({ standing: 'none', times: 3 })
    grouping.setNone(id, false, 'me')
    expect(grouping.details(id)!.problem.standing).toBe('few')
    // One that is empty is gone.
    grouping.move(own, [findings[0]!.key], id, 'me')
    expect(names()).toEqual([['All of it', 4]])
    expect(grouping.details(id)!.problem.standing).toBe('often')
    expect(grouping.details(own)).toBeUndefined()
  })

  it('moves one out of the way that has not come up for a while', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T00:00:00Z') })
    for (let n = 0; n < 3; n++) work('Old')
    await group(groups({ new: [{ name: 'Old', findings: ['f1', 'f2', 'f3'] }] }))
    vi.setSystemTime(new Date('2026-03-01T00:00:00Z'))
    // Time alone says nothing, when there was no work.
    for (let n = 0; n < 9; n++) work()
    expect(grouping.now().problems[0]!.standing).toBe('often')
    work()
    expect(grouping.now().problems[0]!.standing).toBe('quiet')
    work('Old again')
    await group(groups({ known: [{ problem: 'p1', findings: ['f1'] }] }))
    expect(grouping.now().problems[0]!.standing).toBe('often')
  })

  it('takes several agents for many, and tries twice', async () => {
    work(...Array.from({ length: BATCH + 1 }, (_, n) => `Reason ${n}`))
    await group(new Error('no sandbox'), groups({ new: [{ name: 'Many', findings: Array.from({ length: BATCH }, (_, n) => `f${n + 1}`) }] }), groups({ known: [{ problem: 'p1', findings: ['f1'] }] }))
    expect(names()).toEqual([['Many', BATCH + 1]])
    expect(seen).toHaveLength(3)
    expect(grouping.now().grouping).toMatchObject({ state: 'done', usage: { tokens: 200, usd: 1 } })
    work('Another')
    await group(new Error('no sandbox'), { status: 'failed', reason: 'It broke', usage })
    expect(grouping.now()).toMatchObject({ left: 1, grouping: { state: 'failed', problem: 'It broke' } })
  })

  it('waits while your Claude limit is used up', async () => {
    work('One')
    limits = { windows: [], pause: { limit: 'weekly', since: new Date().toISOString() } } as unknown as PlanLimits
    await group()
    expect(grouping.now()).toMatchObject({ grouping: { state: 'running' }, waitsFor: "Claude's weekly limit is used up" })
    expect(() => grouping.start('me')).toThrow('already')
    limits = { windows: [] }
    answers.push(groups({ new: [{ name: 'One', findings: ['f1'] }] }))
    grouping.wake()
    await grouping.idle()
    expect(names()).toEqual([['One', 1]])
  })

  it('goes on after a restart with the same run', async () => {
    work('One')
    answers.push(groups({ new: [{ name: 'One', findings: ['f1'] }] }))
    grouping.start('me')
    grouping.close()
    await grouping.idle()
    expect(store.grouping()).toMatchObject({ state: 'running', batch: { tries: 1 } })
    expect(existsSync(path.join(dir, 'groupings', store.grouping()!.batch!.runId))).toBe(true)
    grouping = make()
    answers.push(groups({ new: [{ name: 'One', findings: ['f1'] }] }))
    grouping.wake()
    await grouping.idle()
    expect(seen[1]!.visit.runId).toBe(seen[0]!.visit.runId)
    expect(names()).toEqual([['One', 1]])
  })
})

it('does all of it over the API', async () => {
  const k = setup()
  vi.spyOn(k.runner, 'runAgent').mockResolvedValue(groups({ new: [{ name: 'Both', findings: ['f1', 'f2'] }] }))
  const id = k.add()
  k.store.record(id, { state: 'running', factoryVersion: 'v1', events: ['One', 'Two'].map((reason, n) => ({ type: 'visit.refused' as const, visit: `build#${n + 1}`, reason, output: {} })) })
  k.store.record(id, { state: 'cancelled' })
  const server = await startServer({ port: 0, uiDir: '', api: { store: k.store, runner: k.runner, user: 'me' } })
  const ask = async (target: string, body?: unknown) => {
    const answer = await fetch(`${server.url}/api/problems${target}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { status: answer.status, body: (await answer.json()) as { left: number; to?: number; problems: { id: number; name: string }[]; findings: { key: string }[] } }
  }
  try {
    expect((await ask('')).body).toMatchObject({ left: 2, problems: [] })
    expect((await ask('/group', {})).status).toBe(200)
    await until(() => k.runner.grouping.now().grouping?.state === 'done')
    expect((await ask('/group', {})).status).toBe(409)
    const { id: problem } = (await ask('')).body.problems[0]!
    const { findings } = (await ask(`/${problem}`)).body
    expect(findings).toHaveLength(2)
    expect((await ask(`/${problem}/move`, { findings: [findings[0]!.key], to: 'Apart' })).body.to).toBeGreaterThan(problem)
    expect((await ask(`/${problem}/name`, { name: 'Rest' })).body.problems.map(({ name }) => name).sort()).toEqual(['Apart', 'Rest'])
    expect((await ask(`/${problem}/none`, { isNone: true })).body.problems).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Rest', standing: 'none' })]))
    expect((await ask(`/${problem}/move`, { to: 1 })).status).toBe(400)
    expect((await ask(`/${problem}/name`, { name: ' ' })).status).toBe(409)
    expect((await ask('/99')).status).toBe(404)
    expect((await ask('/99/name', { name: 'x' })).status).toBe(404)
  } finally {
    await server.close()
    k.runner.close()
    await k.runner.idle()
    k.store.close()
  }
})
