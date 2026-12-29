import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GitHubApi } from '../../src/github.js'
import { Repositories } from '../../src/run/repos.js'
import type { RunnerOptions } from '../../src/run/runner.js'
import type { HistoryEntry } from '../../src/store.js'
import { startFakeGitHub } from '../sources/fake-github.js'
import { REPO, setup, until } from './setup.js'

describe('following a pull request', () => {
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let k: ReturnType<typeof setup>
  let runner: ReturnType<typeof k.newRunner>
  let options: Partial<RunnerOptions>
  let repositories: Repositories

  beforeEach(async () => {
    github = await startFakeGitHub({})
    k = setup()
    github.host(REPO, k.repo)
    options = {
      repos: { [REPO]: `${github.url}/${REPO}.git` },
      github: new GitHubApi({ api: github.url, web: github.url, token: async () => github.token }),
    }
    repositories = new Repositories(path.join(k.home, 'repos'), options.repos)
    runner = k.newRunner(options)
  })
  afterEach(async () => {
    runner.close()
    await runner.idle()
    k.store.close()
    await github.close()
  })

  /** A task whose pull request was just opened. `runner` has made its worktree, but no agent has run. */
  const inReview = async () => {
    const id = k.add()
    const number = github.pulls.length + 1
    const worktree = k.worktree(id)
    // Kiln's own way to make one, without going through a workflow.
    const { branch, base } = await repositories.createWorktree(REPO, id, worktree)
    writeFileSync(path.join(worktree, 'export.txt'), 'by the agent\n')
    const commit = await repositories.commit(REPO, worktree, 'build: Fix export')
    execFileSync('git', ['-C', path.join(k.home, 'repos', `${REPO}.git`), 'push', '--quiet', github.gitDir(REPO), `${commit}:refs/heads/${branch}`])
    github.pulls.push({ number, title: 'Fix export', body: '', head: branch, base: 'trunk', draft: true, sha: commit })
    k.store.record(id, {
      branch, baseCommit: base, factoryVersion: 'v', state: 'in_review', pullRequest: `https://github.com/${REPO}/pull/${number}`,
      events: [{ type: 'visit.started', visit: 'build#1', runId: 'r' }, { type: 'visit.finished', visit: 'build#1', output: {}, commit }, { type: 'pull_request.opened', url: '', draft: true }],
    })
    return { id, number, branch, commit, base }
  }
  type Reviewed = Awaited<ReturnType<typeof inReview>>

  /** A person with a checkout of their own. */
  const person = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-person-'))
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Maria', '-c', 'user.email=m@example.com', ...args], { encoding: 'utf8' }).trim()
    execFileSync('git', ['clone', '--quiet', github.gitDir(REPO), dir])
    const commit = (file: string, text = 'by Maria\n') => {
      writeFileSync(path.join(dir, file), text)
      git('add', '-A')
      git('commit', '--quiet', '-m', `Add ${file}`)
      return git('rev-parse', 'HEAD')
    }
    return { git, commit }
  }

  const found = (id: number, ...types: HistoryEntry['type'][]) => k.store.history(id).filter(({ type }) => types.includes(type))
  const restart = () => {
    runner.close()
    runner = k.newRunner(options)
  }

  it('finishes the task once the pull request is merged', async () => {
    const { id, number } = await inReview()
    await runner.follow()
    expect(k.store.get(id)?.state).toBe('in_review')
    github.change(number, { state: 'closed', merged: true })
    await runner.follow()
    expect(k.store.get(id)).toMatchObject({ state: 'done' })
    expect(found(id, 'pull_request.merged')).toMatchObject([{ by: 'maria', commit: 'f'.repeat(40) }])
  })

  it('ends the task when the pull request is closed, and says so', async () => {
    const { id, number } = await inReview()
    github.change(number, { state: 'closed' })
    await runner.follow()
    expect(k.store.get(id)).toMatchObject({ state: 'cancelled', reason: 'The pull request was closed without being merged.' })
  })

  it('takes over what a person pushed, and leaves their branch as it is', async () => {
    const { id, branch, base }: Reviewed = await inReview()
    const maria = person()
    maria.git('checkout', '--quiet', branch)
    maria.commit('one.txt')
    const theirs = maria.commit('two.txt')
    maria.git('push', '--quiet', 'origin', branch)

    await runner.follow()
    await runner.follow()
    expect(found(id, 'pull_request.pushed')).toMatchObject([{ commit: theirs, commits: 2, by: ['Maria'] }])
    expect(k.store.get(id)).toMatchObject({ state: 'in_review', baseCommit: base })
    expect(readFileSync(path.join(k.worktree(id), 'two.txt'), 'utf8')).toBe('by Maria\n')
    expect((await runner.changesOf(k.store.get(id)!)).files.map(({ name }) => name)).toEqual(['export.txt', 'one.txt', 'two.txt'])
    expect(github.git(REPO, 'rev-parse', branch)).toBe(theirs)
  })

  it('takes them over once when Kiln stopped halfway', async () => {
    const { id, number, branch, commit } = await inReview()
    const maria = person()
    maria.git('checkout', '--quiet', branch)
    const theirs = maria.commit('one.txt')
    maria.git('push', '--quiet', 'origin', branch)
    // It moved the worktree, and stopped before it could save that.
    github.git(REPO, 'update-ref', `refs/pull/${number}/head`, theirs)
    await repositories.takeOver(REPO, k.worktree(id), number, commit)
    expect(existsSync(path.join(k.worktree(id), 'one.txt'))).toBe(true)
    await runner.follow()
    await runner.follow()
    expect(found(id, 'pull_request.pushed')).toMatchObject([{ commit: theirs, commits: 1 }])
  })

  it("doesn't count the main branch's own changes as the task's, after a person merged it in", async () => {
    const { id, branch } = await inReview()
    const maria = person()
    const main = maria.commit('unrelated.txt')
    maria.git('push', '--quiet', 'origin', 'trunk')
    maria.git('checkout', '--quiet', branch)
    maria.git('merge', '--quiet', '--no-edit', 'trunk')
    maria.git('push', '--quiet', 'origin', branch)

    await runner.follow()
    expect(found(id, 'pull_request.pushed')).toMatchObject([{ commits: 1, by: ['Maria'] }])
    expect(k.store.get(id)?.baseCommit).toBe(main)
    expect((await runner.changesOf(k.store.get(id)!)).files.map(({ name }) => name)).toEqual(['export.txt'])
  })

  it('goes along when a person rewrote the branch', async () => {
    const { id, branch, base } = await inReview()
    const maria = person()
    maria.git('checkout', '--quiet', '-B', branch, base)
    const theirs = maria.commit('anew.txt')
    maria.git('push', '--quiet', '--force', 'origin', branch)
    await runner.follow()
    const [pushed] = found(id, 'pull_request.pushed')
    expect(pushed).toMatchObject({ commit: theirs, by: ['Maria'] })
    expect(pushed).not.toHaveProperty('commits')
    expect(existsSync(path.join(k.worktree(id), 'export.txt'))).toBe(false)
  })

  it('saves each review and comment once, also after a restart', async () => {
    const { id, number } = await inReview()
    const copilot = { login: 'Copilot', type: 'Bot' }
    github.change(number, {
      reviews: [{ id: 5, state: 'COMMENTED', user: copilot }, { id: 6, state: 'CHANGES_REQUESTED', body: 'Please add a test.' }, { id: 7, state: 'PENDING', body: 'not sent yet' }],
      lineComments: [{ id: 5, user: copilot, body: 'This can be null.', path: 'export.txt', line: 1 }, { id: 8, body: 'Right.', path: 'export.txt', line: null, original_line: 1, in_reply_to_id: 5 }],
      comments: [{ id: 5, body: 'Nice.' }],
    })
    await runner.follow()
    const talk = () => found(id, 'pull_request.reviewed', 'pull_request.commented')
    const expected = [
      { id: 6, by: 'maria', verdict: 'changes requested', text: 'Please add a test.' },
      { id: 5, by: 'Copilot', isBot: true, text: 'This can be null.', file: 'export.txt', line: 1 },
      { id: 8, by: 'maria', line: 1, replyTo: 5 },
      { id: 5, by: 'maria', text: 'Nice.' },
    ]
    expect(talk()).toMatchObject(expected)

    restart()
    await runner.follow()
    expect(talk()).toHaveLength(4)
    github.change(number, { comments: [{ id: 5, body: 'Nice.' }, { id: 9, body: 'One more thing.' }] })
    await runner.follow()
    expect(talk()).toMatchObject([...expected, { id: 9, text: 'One more thing.' }])
  })

  it('saves how the checks went once all have ended, and again only when that changes', async () => {
    const { id, number, commit } = await inReview()
    const [lint, test] = [{ name: 'lint', status: 'completed', conclusion: 'success' }, { name: 'test', status: 'in_progress', conclusion: null }]
    const look = async (checks: object) => {
      Object.assign(github.pulls[number - 1]!, checks)
      await runner.follow()
      await runner.follow()
      return found(id, 'pull_request.checked')
    }
    expect(await look({ checks: [lint, test] })).toEqual([])
    expect(await look({ checks: [lint, { ...test, status: 'completed', conclusion: 'failure' }], statuses: [{ context: 'deploy', state: 'pending' }] })).toEqual([])
    const failed = { commit, checks: [{ name: 'deploy', result: 'passed' }, { name: 'lint', result: 'passed' }, { name: 'test', result: 'failed' }] }
    expect(await look({ statuses: [{ context: 'deploy', state: 'success' }] })).toMatchObject([failed])
    restart()
    expect(await look({})).toHaveLength(1)
    // Someone ran it again.
    expect(await look({ checks: [lint, { ...test, status: 'completed', conclusion: 'success' }] })).toHaveLength(2)
  })

  it('shows the checks that still run, and saves that there are none only after a while', async () => {
    const { id, number, commit } = await inReview()
    await runner.follow()
    await runner.follow()
    expect(found(id, 'pull_request.checked')).toEqual([])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000)
    await runner.follow()
    await runner.follow()
    vi.restoreAllMocks()
    expect(found(id, 'pull_request.checked')).toMatchObject([{ commit, checks: [] }])

    Object.assign(github.pulls[number - 1]!, { checks: [{ name: 'lint', status: 'in_progress', conclusion: null }] })
    await runner.follow()
    expect(runner.followInfo(k.store.get(id)!).checks).toMatchObject({ commit, all: [{ name: 'lint', result: undefined }] })
  })

  it('counts the checks for the list of tasks, but only those on the newest commit', async () => {
    const { id, number } = await inReview()
    const counts = () => k.store.summary(k.store.get(id)!).checkCounts
    expect(counts()).toBeUndefined()
    const check = (name: string, conclusion: string | null) => ({ name, status: conclusion ? 'completed' : 'in_progress', conclusion })
    Object.assign(github.pulls[number - 1]!, { checks: [check('lint', 'success'), check('types', 'success'), check('test', 'failure'), check('docs', 'skipped'), check('build', null)] })
    await runner.follow()
    expect(counts()).toEqual({ passed: 2, failed: 1, running: 1 })

    // Nothing new, so the page isn't told again.
    let changes = 0
    const stop = k.store.onChange(() => changes++)
    await runner.follow()
    stop()
    expect(changes).toBe(0)

    k.store.record(id, { events: [{ type: 'pull_request.pushed', commit: 'f'.repeat(40), by: ['maria'] }] })
    expect(counts()).toBeUndefined()
    k.store.record(id, { state: 'done' })
    await runner.follow()
    expect(k.store.liveTasks().has(id)).toBe(false)
  })

  it('notes who opened the pull request and when it stops being a draft, and says who is next', async () => {
    const { id, number } = await inReview()
    Object.assign(github.pulls[number - 1]!, { checks: [{ name: 'lint', status: 'completed', conclusion: 'success' }] })
    const next = () => k.store.summary(k.store.get(id)!).turn?.who
    expect(next()).toBe('checks')
    await runner.follow()
    await runner.follow()
    expect(next()).toBe('you')
    github.change(number, { draft: false })
    await runner.follow()
    await runner.follow()
    expect(found(id, 'pull_request.status')).toMatchObject([{ draft: true, author: 'lawrence' }, { draft: false, author: 'lawrence' }])
    expect(next()).toBe('reviewer')
  })

  it('waits one more look before it trusts that all checks have ended', async () => {
    const { id, number } = await inReview()
    Object.assign(github.pulls[number - 1]!, { checks: [{ name: 'lint', status: 'completed', conclusion: 'success' }] })
    await runner.follow()
    expect(found(id, 'pull_request.checked')).toEqual([])
    await runner.follow()
    expect(found(id, 'pull_request.checked')).toHaveLength(1)
  })

  it('loses nothing while GitHub is down', async () => {
    const { id, number } = await inReview()
    github.broken = { status: 502 }
    await runner.follow()
    expect(runner.followInfo(k.store.get(id)!)).toEqual({ problem: expect.stringContaining('a problem of its own') })
    expect(k.store.get(id)?.state).toBe('in_review')
    github.change(number, { state: 'closed', merged: true, comments: [{ id: 1, body: 'Thanks!' }] })
    github.broken = undefined
    await runner.follow()
    expect(k.store.get(id)?.state).toBe('done')
    expect(found(id, 'pull_request.commented')).toHaveLength(1)
  })

  it('says when GitHub shows one pull request no longer, and still follows the others', async () => {
    const [gone, other] = [await inReview(), await inReview()]
    github.pulls.shift()
    github.change(other.number, { state: 'closed', merged: true })
    await runner.follow()
    expect(runner.followInfo(k.store.get(gone.id)!).problem).toContain("doesn't show this pull request any more")
    expect(k.store.get(other.id)?.state).toBe('done')
  })

  it('uses up nothing of the limit while nothing changes', async () => {
    for (let count = 0; count < 5; count++) await inReview()
    await runner.follow()
    await runner.follow()
    const before = { counted: github.counted, asked: github.asked.length }
    await runner.follow()
    expect(github.counted).toBe(before.counted)
    expect(github.asked.length - before.asked).toBe(5 * 3)
  })

  it('looks less often when little of the limit is left', async () => {
    await inReview()
    github.left = 900
    runner = k.newRunner({ ...options, checkEveryMs: 5 })
    runner.start()
    await until(() => github.asked.length >= 6)
    const asked = github.asked.length
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(github.asked.length).toBe(asked)
  })

  it('leaves its place to other tasks', async () => {
    for (let count = 0; count < 3; count++) await inReview()
    const next = k.add('Another')
    runner = k.newRunner({ ...options, tasksAtOnce: 1 })
    runner.wake()
    await runner.idle()
    expect(k.store.get(next)?.state).not.toBe('queued')
  })

  it('stops following a task that you ended, and leaves its pull request open', async () => {
    const { id } = await inReview()
    expect(await runner.cancel(id)).toBe(true)
    await runner.follow()
    expect(github.asked).toEqual([])
    expect(github.written).toEqual([])
  })
})
