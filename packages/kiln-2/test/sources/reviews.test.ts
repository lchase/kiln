import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GitHubApi } from '../../src/github.js'
import type { TaskRunner } from '../../src/run/runner.js'
import { startServer } from '../../src/server.js'
import { createSources } from '../../src/sources/index.js'
import { Intake } from '../../src/sources/intake.js'
import { pullKeyIn } from '../../src/sources/reviews.js'
import { REPO, setup } from '../run/setup.js'
import { startFakeGitHub, type FakePullRequest } from './fake-github.js'

const LINK = `https://github.com/${REPO}/pull`

describe('review requests', () => {
  let k: ReturnType<typeof setup>
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let runner: TaskRunner
  let intake: Intake

  const automate = (name: string, filter = '', more = '') => {
    const dir = path.join(k.factoryDir, 'automations', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'automation.md'), `---\nstage: build\n${more}\ntriggers:\n  - { provider: github, event: pull_request_review_requested, filter: { ${filter} } }\n---\nLook hard.\n`)
  }
  /** A pull request with a branch of its own, which adds one file. */
  const put = (number: number, more: Partial<FakePullRequest> = {}) => {
    const { head = `change-${number}` } = more
    const work = path.join(k.home, `work-${number}`)
    execFileSync('git', ['clone', '--quiet', github.gitDir(REPO), work])
    writeFileSync(path.join(work, `new-${number}.txt`), 'new\n')
    const git = (...args: string[]) => execFileSync('git', ['-C', work, '-c', 'user.name=Maria', '-c', 'user.email=maria@example.com', ...args])
    git('checkout', '--quiet', '-b', head)
    git('add', '-A')
    git('commit', '--quiet', '-m', `Change ${number}`)
    git('push', '--quiet', 'origin', head)
    const sha = github.git(REPO, 'rev-parse', head)
    github.git(REPO, 'update-ref', `refs/pull/${number}/head`, sha)
    github.pulls.push({ number, title: `Change ${number}`, body: 'Adds a file.', head, base: 'trunk', draft: false, sha, author: 'maria', reviewers: ['Lawrence'], ...more })
  }
  const task = (number: number) => k.store.byKey(`review:${REPO}#${number}`)
  const found = () => k.store.list().map(({ dedupeKey }) => Number(dedupeKey.split('#')[1]))
  const skipped = () => intake.status().flatMap((kind) => kind.skipped)
  const run = async () => {
    vi.mocked(runner.wake).mockRestore()
    runner.wake()
    await runner.idle()
  }

  beforeEach(async () => {
    github = await startFakeGitHub({})
    github.writers.push('maria')
    k = setup({ build: ['It adds a file.'], plan: [{ steps: ['Do it'] }] })
    github.host(REPO, k.repo)
    runner = k.newRunner({ github: new GitHubApi({ api: github.url, token: async () => github.token }), repos: { [REPO]: github.gitDir(REPO) } })
    // Nothing starts before a test says so.
    vi.spyOn(runner, 'wake').mockImplementation(() => {})
    intake = new Intake({ store: k.store, runner, ...createSources({}, new GitHubApi({ api: github.url, token: async () => github.token })) })
    automate('reviews')
  })
  afterEach(async () => {
    intake.close()
    runner.close()
    k.runner.close()
    k.store.close()
    await github.close()
  })

  it('takes in those that name you, and leaves alone drafts, your own and those that Kiln opened', async () => {
    put(1)
    put(2, { draft: true })
    put(3, { reviewers: ['someone'], teams: ['core'] })
    put(4, { head: 'kiln2/7' })
    put(5, { author: 'lawrence', reviewers: [], teams: ['core'] })
    await intake.check()
    expect(found()).toEqual([1])
    expect(task(1)).toMatchObject({ source: 'review', automation: 'reviews', title: 'Change 1', text: 'Adds a file.', url: `${LINK}/1`, pull: { number: 1, author: 'maria', into: 'trunk' } })

    github.change(2, { draft: false })
    await intake.check()
    expect(found()).toEqual([1, 2])
    expect(skipped()).toEqual([])
  })

  it('counts requests to a team when you name it, also with its owner', async () => {
    automate('reviews', 'reviewer_teams: [your-name/Core]')
    put(1, { reviewers: [], teams: ['core'] })
    put(2, { reviewers: [], teams: ['docs'] })
    await intake.check()
    expect(found()).toEqual([1])
    expect(task(1)!.pull).toMatchObject({ team: 'core' })
    await intake.check()
    expect(task(1)!.state).toBe('queued')

    github.change(1, { teams: [] })
    await intake.check()
    expect(task(1)!.state).toBe('cancelled')
  })

  it('skips one from somebody who may not write there, until you hand it over', async () => {
    put(1, { author: 'stranger' })
    await intake.check()
    expect(found()).toEqual([])
    expect(skipped()).toMatchObject([{ key: `${REPO}#1`, reason: expect.stringMatching(/^stranger opened it, and can't write to .* hand it over by its link/) }])

    await intake.handOver(`${LINK}/1/files#diff-1`)
    expect(task(1)!.pull).toEqual({ number: 1, author: 'stranger', into: 'trunk', byHand: true })
    await intake.check()
    expect(skipped()).toEqual([])
    // You started it, so it leaves the limit to the others.
    expect(intake.status()).toMatchObject([{ addedToday: 0 }])
  })

  it('can be handed over through the API', async () => {
    put(1)
    const uiDir = path.join(k.home, 'ui')
    mkdirSync(uiDir)
    writeFileSync(path.join(uiDir, 'index.html'), '')
    const server = await startServer({ port: 0, uiDir, api: { store: k.store, runner, intake, user: 'ann' } })
    const add = async (link: string) => {
      const res = await fetch(`${server.url}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) })
      return { status: res.status, body: await res.json() }
    }
    expect(await add(`${LINK}/1`)).toMatchObject({ status: 201, body: { result: 'added', task: { title: 'Change 1' } } })
    expect(await add(`${LINK}/1`)).toMatchObject({ status: 200, body: { result: 'already added' } })
    expect(await add('no link')).toMatchObject({ status: 422, body: { error: expect.stringContaining('Give the link') } })
    github.broken = { status: 503 }
    expect(await add(`${LINK}/2`)).toMatchObject({ status: 503 })
    await server.close()
  })

  it('is started once by a link, in any way of writing it', async () => {
    put(1, { draft: true, author: 'lawrence', reviewers: [] })
    const added = await intake.handOver(`${LINK}/1`.toLowerCase())
    expect(added).toMatchObject({ result: 'added', task: { automation: 'reviews', repo: REPO } })
    expect(await intake.handOver(`${LINK}/1`)).toMatchObject({ result: 'already added', task: { id: added.task.id } })
    await intake.check()
    // Nobody ever asked, so nothing was withdrawn.
    expect(task(1)!.state).toBe('queued')
  })

  it('says why a link leads nowhere', async () => {
    put(1, { state: 'closed', merged: true })
    await expect(intake.handOver('https://github.com/your-name')).rejects.toThrow('Give the link of a pull request')
    await expect(intake.handOver('https://github.com/other/one/pull/1')).rejects.toThrow("The factory doesn't list the repository other/one")
    await expect(intake.handOver(`${LINK}/9`)).rejects.toThrow('GitHub shows no pull request #9')
    await expect(intake.handOver(`${LINK}/1`)).rejects.toThrow('Pull request #1 is already merged')
    automate('reviews', '', 'enabled: false')
    await expect(intake.handOver(`${LINK}/9`)).rejects.toThrow('GitHub shows no pull request #9')
    writeFileSync(path.join(k.factoryDir, 'automations', 'reviews', 'automation.md'), '---\ntriggers:\n  - { provider: github, event: issue_labeled, filter: { labels: [x] } }\n---\n')
    await expect(intake.handOver(`${LINK}/1`)).rejects.toThrow("The factory doesn't say how to review a pull request")
  })

  it('ends a task whose request is gone or whose pull request is merged or closed, also while its kind is paused or turned off', async () => {
    for (const number of [1, 2, 3, 4]) put(number)
    await intake.check()
    await intake.handOver(`${LINK}/4`)
    github.change(1, { reviewers: [] })
    k.store.pauseKind('review/reviews', true)
    await intake.check()
    expect(task(1)).toMatchObject({ state: 'cancelled', reason: expect.stringContaining("doesn't ask for your review any more") })
    expect(task(2)!.state).toBe('queued')

    automate('reviews', '', 'enabled: false')
    github.change(2, { state: 'closed' })
    github.change(3, { state: 'closed', merged: true })
    await intake.check()
    expect(task(2)).toMatchObject({ state: 'cancelled', reason: 'Pull request #2 was closed' })
    expect(task(3)).toMatchObject({ state: 'cancelled', reason: 'Pull request #3 was merged' })
  })

  it('ends no task because GitHub is down or shows nothing', async () => {
    put(1)
    await intake.check()
    github.broken = { status: 503 }
    await intake.check()
    expect(task(1)!.state).toBe('queued')
    github.broken = { status: 404 }
    await intake.check()
    expect(task(1)!.state).toBe('queued')
  })

  it('gives the agents its code to read, and never pushes', async () => {
    put(1)
    // Main moved on since the pull request left it.
    writeFileSync(path.join(k.repo, 'later.txt'), 'later\n')
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', 'later')
    k.git('push', '--quiet', github.gitDir(REPO), 'trunk')
    await intake.check()
    const before = github.git(REPO, 'for-each-ref')
    await run()

    const done = task(1)!
    expect(done).toMatchObject({ state: 'done', outcome: 'Reviewed', reason: 'Kiln read pull request #1, and posted nothing.', baseCommit: github.git(REPO, 'merge-base', 'trunk', 'change-1') })
    expect(done).not.toHaveProperty('branch')
    expect(done).not.toHaveProperty('pullRequest')
    expect(readdirSync(k.worktree(done.id))).toContain('new-1.txt')
    expect(k.store.history(done.id)).toContainEqual(expect.objectContaining({ type: 'pull_request.fetched', commit: github.pulls[0]!.sha }))
    expect((await runner.changesOf(done)).files.map(({ name }) => name)).toEqual(['new-1.txt'])
    expect(github.git(REPO, 'for-each-ref')).toBe(before)
    expect(github.written).toEqual([])
    const visits = path.join(k.home, 'tasks', String(done.id), 'visits')
    const told = readFileSync(path.join(visits, readdirSync(visits)[0]!), 'utf8')
    expect(told).toContain('maria opened pull request #1')
    expect(told).toContain('Look hard.')
  })

  it('throws away what an agent changes, and neither checks it nor merges main when you approve', async () => {
    const file = path.join(k.factoryDir, 'factory.yaml')
    const needs = JSON.stringify({ setup: ['echo changed > README.md; echo new > extra.txt'], checks: ['false'] })
    writeFileSync(file, readFileSync(file, 'utf8').replace('  - { owner: your-name, name: your-repo }', `  - { owner: your-name, name: your-repo, x-kiln: ${needs} }`))
    automate('reviews')
    writeFileSync(path.join(k.factoryDir, 'automations', 'reviews', 'automation.md'), '---\ntriggers:\n  - { provider: github, event: pull_request_review_requested }\n---\n')
    runner.close()
    runner = k.newRunner({ github: new GitHubApi({ api: github.url, token: async () => github.token }), repos: { [REPO]: github.gitDir(REPO) }, commandsHere: true })
    vi.spyOn(runner, 'wake').mockImplementation(() => {})
    intake.close()
    intake = new Intake({ store: k.store, runner, ...createSources({}, new GitHubApi({ api: github.url, token: async () => github.token })) })
    put(1)
    await intake.check()
    await run()
    const { id } = task(1)!
    expect(task(1)!.state).toBe('waiting')
    const status = () => execFileSync('git', ['-C', k.worktree(id), 'status', '--porcelain'], { encoding: 'utf8' })
    expect(status()).toBe('')
    expect(readFileSync(path.join(k.worktree(id), 'README.md'), 'utf8')).toBe('A throwaway repository.\n')
    expect(await runner.mainNews(task(1)!)).toBeUndefined()

    put(2)
    github.git(REPO, 'update-ref', 'refs/heads/trunk', github.pulls[1]!.sha)
    runner.answer(id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'ann' })
    await runner.idle()
    expect(task(1)!.state).toBe('done')
    const types = new Set(k.store.history(id).map(({ type }) => type))
    for (const type of ['main.merged', 'main.unchanged', 'checks.started', 'pull_request.opened'] as const) expect(types).not.toContain(type)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('comes after your own work', async () => {
    put(1)
    put(2, { reviewers: [] })
    await intake.check()
    k.add('Mine')
    await intake.handOver(`${LINK}/2`)
    const order: string[] = []
    k.store.onChange(() => void k.store.inState('running').forEach(({ title }) => order.includes(title) || order.push(title)))
    runner.close()
    runner = k.newRunner({ github: new GitHubApi({ api: github.url, token: async () => github.token }), repos: { [REPO]: github.gitDir(REPO) }, tasksAtOnce: 1 })
    k.withoutApproval()
    runner.wake()
    await runner.idle()
    await runner.idle()
    expect(order).toEqual(['Mine', 'Change 2', 'Change 1'])
  })
})

it('reads only links of pull requests on GitHub', () => {
  expect(pullKeyIn(' https://github.com/a/b.c/pull/12?x=1 ')).toBe('a/b.c#12')
  for (const link of ['https://github.com/a/b/issues/12', 'https://example.com/a/b/pull/12', 'a/b#12', 'https://github.com/a/b/pull/12x']) expect(pullKeyIn(link)).toBeUndefined()
})
