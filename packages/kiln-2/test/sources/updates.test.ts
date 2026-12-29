import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GitHubApi } from '../../src/github.js'
import type { RunnerOptions, TaskRunner } from '../../src/run/runner.js'
import { createSources } from '../../src/sources/index.js'
import { Intake } from '../../src/sources/intake.js'
import { DependencyUpdates } from '../../src/sources/updates.js'
import { compareChecks, testedIn } from '../../src/update.js'
import { FAKE_YAK, REPO, setup, until } from '../run/setup.js'
import { startFakeGitHub, type FakePullRequest } from './fake-github.js'

const BOT = 'dependabot[bot]'
/** Passes with version 1 only. */
const NEEDS_1 = 'grep 1 version.txt'

describe('dependency updates', () => {
  let k: ReturnType<typeof setup>
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let runner: TaskRunner
  let intake: Intake

  const api = () => new GitHubApi({ api: github.url, token: async () => github.token })
  const automate = (filter = `authors: ["${BOT}"], skip_bots: none`, more = '') => {
    const dir = path.join(k.factoryDir, 'automations', 'updates')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'automation.md'), `---\n${more}\ntriggers:\n  - { provider: github, event: pull_request_opened, filter: { ${filter} } }\n---\n`)
  }
  /** Kiln with a repository that has these commands. Nothing starts before `run`. */
  const start = (needs: object, options: Partial<RunnerOptions> = {}) => {
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace(/ {2}- \{ owner: your-name, name: your-repo.*/, `  - { owner: your-name, name: your-repo, x-kiln: ${JSON.stringify(needs)} }`))
    runner = k.newRunner({ github: api(), repos: { [REPO]: github.gitDir(REPO) }, commandsHere: true, ...options })
    vi.spyOn(runner, 'wake').mockImplementation(() => {})
    intake = new Intake({ store: k.store, runner, ...createSources({}, api()) })
  }
  const work = (number: number) => path.join(k.home, `work-${number}`)
  const git = (number: number, ...args: string[]) => execFileSync('git', ['-C', work(number), '-c', 'user.name=Bot', '-c', 'user.email=bot@example.com', ...args], { stdio: 'pipe' })
  /** Has the bot push this to its pull request. */
  const push = (number: number, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(work(number), name), text)
    git(number, 'add', '-A')
    git(number, 'commit', '--quiet', '-m', `Update ${number}`)
    git(number, 'push', '--quiet', 'origin', `HEAD:bot/${number}`)
    const sha = github.git(REPO, 'rev-parse', `bot/${number}`)
    github.git(REPO, 'update-ref', `refs/pull/${number}/head`, sha)
    const pull = github.pulls.find((other) => other.number === number)
    if (pull) github.change(number, { sha })
    return sha
  }
  const put = (number: number, files: Record<string, string> = { 'version.txt': '2\n' }, more: Partial<FakePullRequest> = {}) => {
    execFileSync('git', ['clone', '--quiet', github.gitDir(REPO), work(number)], { stdio: 'pipe' })
    const sha = push(number, files)
    github.pulls.push({ number, title: `Bump lib ${number}`, body: 'Notes', head: `bot/${number}`, base: 'trunk', draft: false, sha, author: BOT, ...more })
  }
  const commitToMain = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(k.repo, name), text)
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', 'main')
    k.git('push', '--quiet', github.gitDir(REPO), 'trunk')
  }
  const task = (number: number) => k.store.byKey(`update:${REPO}#${number}`)
  const found = () => k.store.list().map(({ dedupeKey }) => Number(dedupeKey.split('#')[1])).sort()
  const historyOf = (number: number) => k.store.history(task(number)!.id)
  const test = (number: number) => testedIn(historyOf(number))
  const verdicts = (number: number) => compareChecks(test(number)!).map(({ withUpdate, verdict }) => [withUpdate.command, verdict])
  const wake = () => {
    vi.mocked(runner.wake).mockRestore()
    runner.wake()
  }
  const run = async () => {
    wake()
    await runner.idle()
    vi.spyOn(runner, 'wake').mockImplementation(() => {})
  }

  beforeEach(async () => {
    github = await startFakeGitHub({})
    k = setup()
    writeFileSync(path.join(k.repo, 'version.txt'), '1\n')
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', 'version')
    github.host(REPO, k.repo)
    automate()
  })
  afterEach(async () => {
    intake?.close()
    runner?.close()
    k.runner.close()
    k.store.close()
    await github.close()
  })

  it('come from the bots that you name, and from nobody else', async () => {
    start({ checks: ['true'] })
    put(1)
    put(2, undefined, { author: 'dependabot' })
    put(3, undefined, { draft: true })
    put(4, undefined, { author: 'renovate[bot]' })
    await intake.check()
    expect(found()).toEqual([1])
    expect(task(1)).toMatchObject({ source: 'update', automation: 'updates', title: 'Bump lib 1', pull: { number: 1, author: BOT, into: 'trunk', isUpdate: true } })

    // The short name is that of the bot, and never that of a person.
    const { items } = await new DependencyUpdates({ authors: ['Dependabot', 'renovate'], github: api() }).list([REPO], new AbortController().signal)
    expect(items.map(({ key }) => key)).toEqual([`${REPO}#1`, `${REPO}#2`, `${REPO}#4`])
  })

  it('are blamed only for what passes without them', async () => {
    start({ setup: ['echo ready > made.txt'], checks: ['cat made.txt', NEEDS_1, 'false', 'true'] })
    put(1)
    await intake.check()
    const before = github.git(REPO, 'for-each-ref')
    await run()
    expect(task(1)).toMatchObject({ state: 'done', outcome: 'Breaks 1 check', reason: '1 check fails with this update and passes without it. 1 check fails without it too.' })
    expect(verdicts(1)).toEqual([['cat made.txt', 'passes'], [NEEDS_1, 'broken'], ['false', 'failed before'], ['true', 'passes']])
    // The last one passed with the update, so there was no need to try it.
    expect(test(1)!.without!.map(({ command }) => command)).toEqual(['cat made.txt', NEEDS_1, 'false'])
    // No agent worked on it, and nothing left Kiln.
    expect(historyOf(1).filter(({ type }) => type === 'visit.started')).toEqual([])
    expect(github.git(REPO, 'for-each-ref')).toBe(before)
    expect(github.written).toEqual([])
    expect(readdirSync(path.join(k.home, 'tasks', String(task(1)!.id), 'copies'))).toEqual([])
  })

  it('that pass need no second run, and those that break nothing new say so', async () => {
    start({ checks: ['grep 2 version.txt || test -f old'] })
    put(1)
    put(2, { 'other.txt': 'x' })
    await intake.check()
    await run()
    expect(task(1)).toMatchObject({ state: 'done', outcome: 'Checks pass' })
    expect(test(1)).not.toHaveProperty('without')
    expect(task(2)).toMatchObject({ outcome: 'Breaks nothing new' })
  })

  it('are told apart from a setup that fails with or without them', async () => {
    start({ setup: [NEEDS_1], checks: ['true'] })
    put(1)
    await intake.check()
    await run()
    expect(task(1)!.outcome).toBe('Breaks the setup')
    expect(verdicts(1)).toEqual([[NEEDS_1, 'broken']])

    commitToMain({ 'version.txt': '3\n' })
    put(2, { 'other.txt': 'x' })
    put(3, { 'version.txt': '1\n', 'broken.txt': 'x' })
    start({ setup: [NEEDS_1], checks: ['test ! -f broken.txt'] })
    await intake.check()
    await run()
    expect(task(2)!.outcome).toBe('Breaks nothing new')
    expect(task(3)!.outcome).toBe("Can't tell what it breaks")
    expect(verdicts(3)).toEqual([['test ! -f broken.txt', 'unclear']])
  })

  it('are tried together with the newest main branch', async () => {
    start({ checks: ['test -f fix.txt', NEEDS_1] })
    put(1, { 'other.txt': 'x' })
    commitToMain({ 'fix.txt': 'x' })
    await intake.check()
    await run()
    expect(task(1)!.outcome).toBe('Checks pass')
    expect(test(1)).toMatchObject({ commit: github.pulls[0]!.sha, main: github.git(REPO, 'rev-parse', 'trunk') })
  })

  it('are tried on the code that they were made for when they conflict with it', async () => {
    start({ checks: [NEEDS_1] })
    put(1)
    const old = github.git(REPO, 'rev-parse', 'trunk')
    commitToMain({ 'version.txt': '3\n' })
    await intake.check()
    await run()
    expect(test(1)).toMatchObject({ hasConflicts: true, main: old })
    expect(task(1)!.outcome).toBe('Breaks 1 check')
  })

  it('run in the sandbox, with only the websites that you allowed', async () => {
    start({ allow: ['registry.npmjs.org'], setup: ['npm ci'], checks: ['npm test'] }, { adapter: 'claude-code', commandsHere: undefined, command: FAKE_YAK, sandbox: { allow: ['example.com'] }, checkSetup: async () => [] })
    put(1)
    await intake.check()
    const dir = path.join(k.home, 'tasks', String(task(1)!.id), 'with-update', 'checks')
    wake()
    await until(() => existsSync(dir) && readdirSync(dir).some((name) => name.endsWith('.json')))
    const { steps } = JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]!), 'utf8')) as { steps: { command: object }[] }
    expect(steps).toHaveLength(2)
    for (const { command } of steps) expect(command).toMatchObject({ sandbox: 'microvm', allowedDomains: ['example.com', 'registry.npmjs.org'] })
    await runner.cancel(task(1)!.id)
    await runner.idle()
    expect(task(1)!.state).toBe('cancelled')
  })

  it('never run outside the sandbox', async () => {
    start({ checks: ['true'] }, { commandsHere: false })
    put(1)
    await intake.check()
    await run()
    expect(task(1)).toMatchObject({ state: 'failed', reason: expect.stringContaining('never run outside one') })
  })

  it('end when the bot replaces them with a newer one, which gets its own task', async () => {
    start({ checks: ['until test -f ../../go; do sleep 0.05; done'] })
    put(1)
    await intake.check()
    wake()
    await until(() => historyOf(1).some(({ type }) => type === 'update.testing'))
    github.change(1, { state: 'closed' })
    put(2, { 'version.txt': '3\n' })
    await intake.check()
    await until(() => task(1)!.state === 'cancelled')
    expect(task(1)!.reason).toBe('Pull request #1 was closed')
    expect(found()).toEqual([1, 2])
    expect(test(1)).toBeUndefined()
    await intake.check()
    expect(task(1)!.state).toBe('cancelled')
    await runner.cancel(task(2)!.id)
    await runner.idle()
  })

  it('are checked again when the bot adds commits, in the same task', async () => {
    start({ checks: [NEEDS_1] })
    put(1)
    await intake.check()
    await run()
    expect(task(1)!.outcome).toBe('Breaks 1 check')
    await intake.check()
    expect(task(1)!.state).toBe('done')

    const sha = push(1, { 'version.txt': '2, not 1\n' })
    await intake.check()
    expect(task(1)!.state).toBe('queued')
    expect(task(1)!.outcome).toBeUndefined()
    expect(test(1)).toBeUndefined()
    await run()
    expect(task(1)).toMatchObject({ state: 'done', outcome: 'Checks pass' })
    expect(test(1)!.commit).toBe(sha)
    expect(found()).toEqual([1])
    // It was let in once already.
    expect(intake.status()).toMatchObject([{ addedToday: 1 }])
  })

  it('stop and start again when the commits come while the checks run, but stay ended when you ended them', async () => {
    start({ checks: ['until test -f go.txt; do sleep 0.05; done'] })
    put(1)
    await intake.check()
    wake()
    await until(() => historyOf(1).some(({ type }) => type === 'update.testing'))
    const sha = push(1, { 'go.txt': 'x' })
    await intake.check()
    expect(historyOf(1)).toContainEqual(expect.objectContaining({ type: 'state', to: 'cancelled', reason: 'It has new commits, so Kiln starts again with those' }))
    await runner.idle()
    expect(test(1)!.commit).toBe(sha)
    expect(task(1)).toMatchObject({ state: 'done', outcome: 'Checks pass' })

    put(2, { 'wait.txt': 'x' })
    await intake.check()
    await runner.cancel(task(2)!.id)
    push(2, { 'go.txt': 'x' })
    await intake.check()
    expect(task(2)!.state).toBe('cancelled')
  })

  it('go on after Kiln stops halfway', async () => {
    start({ checks: ['echo x >> ../../ran; until test -f ../../go; do sleep 0.05; done', NEEDS_1] })
    put(1)
    await intake.check()
    const dir = path.join(k.home, 'tasks', String(task(1)!.id))
    wake()
    await until(() => existsSync(path.join(dir, 'ran')))
    runner.close()
    intake.close()
    start({ checks: ['echo x >> ../../ran; until test -f ../../go; do sleep 0.05; done', NEEDS_1] })
    writeFileSync(path.join(dir, 'go'), '')
    await run()
    expect(task(1)).toMatchObject({ state: 'done', outcome: 'Breaks 1 check' })
    // Once with the update and once without it.
    expect(readFileSync(path.join(dir, 'ran'), 'utf8')).toBe('x\nx\n')
  })

  it('wait while you have them paused, also for another run', async () => {
    start({ checks: ['true'] })
    put(1)
    await intake.check()
    await run()
    push(1, { 'other.txt': 'x' })
    k.store.pauseKind('update/updates', true)
    await intake.check()
    expect(task(1)!.state).toBe('done')
    expect(intake.status()).toMatchObject([{ held: 1 }])
    k.store.pauseKind('update/updates', false)
    await intake.check()
    expect(task(1)!.state).toBe('queued')
  })
})
