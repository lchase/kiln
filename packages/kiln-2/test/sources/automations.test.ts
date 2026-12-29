import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SourcesConfig } from '../../src/config.js'
import { GitHubApi } from '../../src/github.js'
import { approvePlan } from '../../src/run/plans.js'
import { createSources } from '../../src/sources/index.js'
import { Intake } from '../../src/sources/intake.js'
import { REPO, setup } from '../run/setup.js'
import { startFakeGitHub, type FakeIssue } from './fake-github.js'

describe('kinds of work', () => {
  let k: ReturnType<typeof setup>
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let intake: Intake

  const put = (...issues: FakeIssue[]) => void (github.repos[REPO] = issues)
  const automate = (name: string, settings: string, prompt = '') => {
    const dir = path.join(k.factoryDir, 'automations', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'automation.md'), `---\n${settings}\n---\n${prompt}\n`)
  }
  const issues = (label: string, more = '') => `${more}\ntriggers:\n  - { provider: github, event: issue_labeled, filter: { labels: [${label}] } }`
  const task = (number: number) => k.store.byKey(`github:${REPO}#${number}`)
  const kinds = () => intake.status().map(({ automation }) => automation?.name)
  const start = (config: SourcesConfig = {}) => {
    intake?.close()
    intake = new Intake({ store: k.store, runner: k.runner, ...createSources(config, new GitHubApi({ api: github.url, token: async () => github.token })) })
  }

  beforeEach(async () => {
    github = await startFakeGitHub({ [REPO]: [] })
    k = setup({ build: ['Built it.'], plan: [{ steps: ['Do it'] }] })
    // Nothing starts before a test says so.
    vi.spyOn(k.runner, 'wake').mockImplementation(() => {})
  })
  afterEach(async () => {
    intake.close()
    k.runner.close()
    k.store.close()
    await github.close()
  })

  it('start at their own stages, with their own words for the agents', async () => {
    automate('chores', issues('chore', 'stage: build'), 'This is a chore.')
    put({ number: 1, labels: ['chore'] }, { number: 2, labels: ['feature'] })
    start({ github: { label: 'feature' } })
    await intake.check()
    expect([task(1), task(2)]).toMatchObject([{ automation: 'chores' }, { state: 'queued' }])
    expect(task(2)).not.toHaveProperty('automation')

    vi.mocked(k.runner.wake).mockRestore()
    k.runner.wake()
    await k.runner.idle()
    const visits = (number: number) => k.store.history(task(number)!.id).flatMap((entry) => (entry.type === 'visit.started' ? [entry.visit] : []))
    expect([visits(1), visits(2)]).toEqual([['build#1'], ['plan#1']])
    expect(k.runner.stagesOf(task(1)!).map(({ name }) => name)).toEqual(['build'])
    expect(k.runner.stagesOf(task(2)!).map(({ name }) => name)).toEqual(['plan', 'build'])
    const dir = path.join(k.home, 'tasks', String(task(1)!.id), 'visits')
    expect(readFileSync(path.join(dir, readdirSync(dir)[0]!), 'utf8')).toContain('This is a chore.')
  })

  it('give an issue that fits two kinds to the first, also when that has reached its limit', async () => {
    automate('a', issues('one', 'x-kiln: { newTasksPerDay: 1 }'))
    automate('b', issues('two'))
    put({ number: 1, labels: ['one', 'two'] }, { number: 2, labels: ['one', 'two'] }, { number: 3, labels: ['two'] }, { number: 4, labels: ['mine', 'two'] })
    start({ github: { label: 'mine' } })
    await intake.check()
    await intake.check()

    expect(k.store.list().map(({ dedupeKey, automation }) => [dedupeKey.split('#')[1], automation]).sort()).toEqual([['1', 'a'], ['3', 'b'], ['4', 'b']])
    expect(intake.status()).toMatchObject([
      { automation: { name: 'a' }, addedToday: 1, newTasksPerDay: 1, held: 1, nextAt: expect.any(String) },
      { automation: { name: 'b' }, addedToday: 2, newTasksPerDay: 10, held: 0 },
      { title: 'GitHub issues', addedToday: 0 },
    ])
  })

  it('come and go with the factory, without a restart', async () => {
    start()
    await intake.check()
    expect(kinds()).toEqual([])
    automate('bugs', issues('bug'))
    put({ number: 1, labels: ['bug'] })
    await intake.check()
    expect(kinds()).toEqual(['bugs'])
    expect(task(1)).toMatchObject({ automation: 'bugs' })

    automate('bugs', issues('bug', 'enabled: false'))
    put({ number: 1, labels: ['bug'] }, { number: 2, labels: ['bug'] })
    await intake.check()
    expect(intake.status()).toMatchObject([{ automation: { enabled: false }, addedToday: 1, held: 0 }])
    expect(task(2)).toBeUndefined()
  })

  it('leave what is turned off to the next kind', async () => {
    automate('a', issues('one', 'enabled: false'))
    automate('b', issues('one'))
    put({ number: 1, labels: ['one'] })
    start()
    await intake.check()
    expect(task(1)).toMatchObject({ automation: 'b' })
  })

  it('stop a task that waits when its automation is gone', async () => {
    automate('bugs', issues('bug'))
    put({ number: 1, labels: ['bug'], blockedBy: [`${REPO}#2`] }, { number: 2, labels: [] })
    start()
    await intake.check()
    expect(task(1)).toMatchObject({ state: 'blocked' })
    rmSync(path.join(k.factoryDir, 'automations'), { recursive: true })
    await intake.check()
    expect(task(1)).toMatchObject({ state: 'stuck', reason: expect.stringContaining('no longer has the automation "bugs"') })
  })

  it('fail a task that has not started when its automation is gone', async () => {
    automate('bugs', issues('bug'))
    put({ number: 1, labels: ['bug'] })
    start()
    await intake.check()
    rmSync(path.join(k.factoryDir, 'automations'), { recursive: true })
    vi.mocked(k.runner.wake).mockRestore()
    k.runner.wake()
    await k.runner.idle()
    expect(task(1)).toMatchObject({ state: 'failed', reason: expect.stringContaining('the factory has no automation "bugs" any more') })
  })

  it('hand their plans to all tickets of it, and leave parts of another kind alone', async () => {
    automate('a', issues('small'))
    automate('b', issues('big', 'stage: build'))
    put({ number: 1, labels: ['big'], parts: [`${REPO}#2`] }, { number: 2, labels: ['small'], body: 'Blocked by: None' })
    start()
    await intake.check()
    expect(k.store.list()).toEqual([])
    expect(k.store.plans()).toMatchObject([{ source: { key: `${REPO}#1`, automation: 'b' } }])
    await intake.check()
    expect(k.store.plans()).toHaveLength(1)
    expect(k.store.list()).toEqual([])

    const [plan] = k.store.plans()
    approvePlan(plan!.id, { seen: plan!.updatedAt, by: 'lawrence' }, k)
    expect(task(2)).toMatchObject({ automation: 'b' })
    expect(intake.status()).toMatchObject([{ addedToday: 0 }, { addedToday: 0 }])
  })

  it('send the status back for each kind, and refuse a label that is also a status', async () => {
    automate('bad', issues('doing'))
    automate('good', issues('bug'))
    put({ number: 1, labels: ['doing', 'bug'] }, { number: 2, labels: ['bug'] })
    start({ github: { statusLabels: { started: 'doing' } } })
    intake.start()
    await vi.waitFor(() => expect(task(2)).toBeDefined())
    expect(task(1)).toBeUndefined()
    expect(intake.status()).toMatchObject([
      { problems: [expect.stringContaining('"doing" is also in statusLabels')], updates: { supported: ['started'] } }, { problems: [] },
    ])
    expect(intake.status()[1]).not.toHaveProperty('updates')
    k.store.record(task(2)!.id, { state: 'running' })
    await vi.waitFor(() => expect(github.repos[REPO]![1]!.labels).toContain('doing'))
  })

  it('start nothing new while you paused them, also after a restart', async () => {
    automate('a', issues('one', 'stage: build'))
    automate('b', issues('two', 'stage: build'))
    put({ number: 1, labels: ['one'] })
    start()
    await intake.check()
    k.store.pauseKind('github/a', true)
    put({ number: 1, labels: ['one'] }, { number: 2, labels: ['one', 'two'] }, { number: 3, labels: ['two'] })
    start()
    await intake.check()
    expect(intake.status()).toMatchObject([{ pausedAt: expect.any(String), held: 1 }, { held: 0, addedToday: 1 }])
    expect(task(2)).toBeUndefined()

    vi.mocked(k.runner.wake).mockRestore()
    k.runner.close()
    k.runner = k.newRunner()
    k.runner.wake()
    await k.runner.idle()
    expect([task(1), task(3)]).toMatchObject([{ state: 'queued' }, { state: 'done' }])
    expect(k.store.summary(task(1)!)).toMatchObject({ isHeld: true })

    k.store.pauseKind('github/a', false)
    await intake.check()
    k.runner.wake()
    await k.runner.idle()
    expect([task(1), task(2)]).toMatchObject([{ state: 'done', automation: 'a' }, { state: 'done', automation: 'a' }])
  })

  it('let what has started finish while they are paused', async () => {
    automate('a', issues('one'))
    put({ number: 1, labels: ['one'] })
    start()
    await intake.check()
    vi.mocked(k.runner.wake).mockRestore()
    k.runner.wake()
    await k.runner.idle()
    expect(task(1)).toMatchObject({ state: 'waiting' })
    k.store.pauseKind('github/a', true)
    k.runner.answer(task(1)!.id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'lawrence' })
    await k.runner.idle()
    expect(task(1)).toMatchObject({ state: 'done' })
  })

  it('say how a task without a pull request ended', async () => {
    const file = path.join(k.factoryDir, 'factory.yaml')
    const text = readFileSync(file, 'utf8')
    writeFileSync(file, text.replace(/to: end\n/, "to:\n        - { stage: end, when: Always., x-kiln: { otherwise: true, pullRequest: false, outcome: Review posted } }\n"))
    automate('a', issues('one', 'stage: build'))
    put({ number: 1, labels: ['one'] })
    start()
    await intake.check()
    vi.mocked(k.runner.wake).mockRestore()
    k.runner.wake()
    await k.runner.idle()
    expect(task(1)).toMatchObject({ state: 'done', outcome: 'Review posted' })
  })

  it('all wait when GitHub is down', async () => {
    automate('a', issues('one'))
    automate('b', issues('two'))
    start()
    github.broken = { status: 502, body: '' }
    await intake.check()
    expect(intake.status()).toMatchObject([{ down: expect.any(String) }, { down: expect.any(String) }])
    github.broken = undefined
    await intake.check()
    expect(intake.status().map(({ down }) => down)).toEqual([undefined, undefined])
  })
})
