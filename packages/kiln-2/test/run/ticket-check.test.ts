import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { asksOf, readyPrompt, uncheckedIn, type FolderFile } from '../../src/plan.js'
import { approvePlan } from '../../src/run/plans.js'
import { addTicketFolder } from '../../src/sources/folder.js'
import { copyRunnableDelivery } from '../factory/helpers.js'
import { FAKE_YAK, REPO, setup, until } from './setup.js'

const file = (name: string, text: string): FolderFile => ({ name, text })
const FILES = [file('01-a.md', 'Save a CSV.\n\nBlocked by: none'), file('02-b.md', 'Save a CSV, too.\n\nBlocked by: 01')]
const answer = (missing: string[], ...criteria: string[]) => ({ criteria: criteria.map((text) => ({ id: text, text, test: '' })), missing })

describe('checking the tickets of a plan', () => {
  let k: ReturnType<typeof setup>
  afterEach(() => {
    k.runner.close()
    k.store.close()
  })
  const start = (answers: Record<string, unknown[]>, options = {}, root = copyRunnableDelivery().root) => {
    k = setup(answers, options, root)
    const { plan } = addTicketFolder(REPO, { name: 'export', files: FILES }, k.store)
    return plan
  }
  const checks = () => Object.values(k.store.plan(1)?.checks ?? {})

  it('says what is missing, without starting a task or changing the plan', async () => {
    const plan = start({ check_ticket: [answer(['Say where.'])] })
    k.runner.checkTickets(plan)
    await k.runner.idle()
    expect(checks()).toMatchObject([{ state: 'done', missing: ['Say where.'], usage: { tokens: 15 } }, { state: 'done', missing: ['Say where.'] }])
    expect(k.store.list()).toEqual([])
    expect(k.store.plan(1)?.updatedAt).toBe(plan.updatedAt)
    expect(readdirSync(path.join(k.home, 'ticket-checks'))).toEqual([])
    expect(uncheckedIn(k.store.plan(1)!, {})).toEqual([])
    expect(asksOf(k.store.plan(1)!, { unclear: [], loops: [] })).toBe("2 tickets aren't ready")
    expect(readyPrompt(k.store.plan(1)!)).toContain('- 01-a.md: Say where.\n- 02-b.md: Say where.')
  })

  it('has an answer corrected that is not true', async () => {
    k = setup({ check_ticket: [answer([], 'It is fast'), answer([], 'Save a CSV')] }, {}, copyRunnableDelivery().root)
    k.runner.checkTickets(addTicketFolder(REPO, { name: 'export', files: FILES.slice(0, 1) }, k.store).plan)
    await k.runner.idle()
    // The mock agent starts with its first answer in every run, so it never gets better. Asked the very same again, yak repeats its answer for free.
    expect(checks()).toMatchObject([{ state: 'failed', reason: expect.stringContaining('"It is fast", which isn\'t in the ticket'), usage: { tokens: 30 } }])
  })

  it('tells the agent what comes before the ticket, and stops when the plan starts', async () => {
    const plan = start({}, { command: FAKE_YAK, tasksAtOnce: 2 })
    k.runner.checkTickets(plan)
    const dir = path.join(k.home, 'ticket-checks')
    const prompts = () => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : []).filter((name) => /visits\/[^/]+\.json$/.test(name)).map((name) => readFileSync(path.join(dir, name), 'utf8'))
    await until(() => prompts().length === 2)
    expect(prompts().filter((text) => text.includes('nothing that these tickets add is missing')).length).toBe(1)
    expect(checks().map(({ state }) => state)).toEqual(['running', 'running'])

    // A changed first ticket also counts for the one that waits for it.
    addTicketFolder(REPO, { name: 'export', files: [file('01-a.md', 'Save an XLS.\n\nBlocked by: none'), FILES[1]!] }, k.store)
    expect(checks()).toEqual([])
    k.runner.wake()
    await k.runner.idle()
    expect(readdirSync(dir)).toEqual([])
    expect(checks()).toEqual([])
  })

  it('goes on after a restart, and only for the plan that was asked about', async () => {
    const plan = start({ check_ticket: [answer([], 'Save a CSV')] }, { tasksAtOnce: 1 })
    k.runner.checkTickets(plan)
    k.runner.close()
    // In another process, git and the agent would only have been left alone.
    await k.runner.idle()
    expect(checks().map(({ state }) => state)).toEqual(['running', 'waiting'])
    const next = k.newRunner()
    next.wake()
    await next.idle()
    next.close()
    expect(checks()).toMatchObject([{ state: 'done', missing: [] }, { state: 'done', missing: [] }])
  })

  it('needs a workflow that starts with a check of the ticket', () => {
    const plan = start({}, {}, path.resolve('examples/simple'))
    expect(k.runner.canCheckTickets(REPO)).toBe(false)
    expect(() => k.runner.checkTickets(plan)).toThrow("doesn't start with a stage that checks the ticket")
  })

  it('refuses once the plan has started, and forgets what was not finished', () => {
    const plan = start({}, { checkSetup: async () => [], adapter: 'claude-code' })
    expect(k.runner.canCheckTickets(REPO)).toBe(true)
    k.runner.checkTickets(plan)
    const runner = { factoryFor: () => ({ name: 'w' }), wake: () => {} } as never
    approvePlan(1, { seen: plan.updatedAt, by: 'lawrence' }, { store: k.store, runner })
    expect(checks()).toEqual([])
    expect(() => k.runner.checkTickets(k.store.plan(1)!)).toThrow('lawrence already approved this plan')
  })
})
