import { existsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitHubApi } from '../../src/github.js'
import { findLoop, outcomeOf } from '../../src/run/blockers.js'
import { Repositories } from '../../src/run/repos.js'
import { GitHubIssues } from '../../src/sources/github.js'
import { Intake } from '../../src/sources/intake.js'
import type { HistoryEntry } from '../../src/store.js'
import { startFakeGitHub, type FakeIssue } from '../sources/fake-github.js'
import { REPO, setup } from './setup.js'

describe('a task that waits for another one', () => {
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let k: ReturnType<typeof setup>
  let runner: ReturnType<typeof k.newRunner>
  let intake: Intake
  let issues: FakeIssue[]
  let options: { repos: Record<string, string>; github: GitHubApi }

  beforeEach(async () => {
    issues = [
      { number: 1, title: 'Set up export', labels: [] },
      { number: 2, title: 'Fix export', labels: ['ready'], blockedBy: [`${REPO}#1`] },
    ]
    github = await startFakeGitHub({ [REPO]: issues })
    k = setup({ plan: [{ steps: ['Do it'] }] })
    github.host(REPO, k.repo)
    options = { repos: { [REPO]: `${github.url}/${REPO}.git` }, github: new GitHubApi({ api: github.url, web: github.url, token: async () => github.token }) }
    start()
  })
  afterEach(async () => {
    intake.close()
    runner.close()
    await runner.idle()
    k.store.close()
    await github.close()
  })

  const start = () => {
    runner = k.newRunner(options)
    intake = new Intake({ store: k.store, runner, sources: [{ source: new GitHubIssues({ label: 'ready', github: options.github }), newTasksPerDay: 10 }] })
  }
  const named = (title: string) => k.store.list().find((task) => task.title === title)!
  const waiting = () => named('Fix export')
  const change = (number: number, more: Partial<FakeIssue>) => Object.assign(issues.find((issue) => issue.number === number)!, more)

  /** Kiln's own task for the first issue, with its pull request open. */
  const blockerInReview = async () => {
    const { task } = k.store.add({ source: 'github', dedupeKey: `github:${REPO}#1`, repo: REPO, title: 'Set up export', text: '', workflow: 'Simple' })
    const repositories = new Repositories(path.join(k.home, 'repos'), options.repos)
    const worktree = k.worktree(task.id)
    const { branch, base } = await repositories.createWorktree(REPO, task.id, worktree)
    writeFileSync(path.join(worktree, 'export.txt'), 'by the agent\n')
    const commit = await repositories.commit(REPO, worktree, 'build: Set up export')
    execFileSync('git', ['-C', path.join(k.home, 'repos', `${REPO}.git`), 'push', '--quiet', github.gitDir(REPO), `${commit}:refs/heads/${branch}`])
    github.pulls.push({ number: 9, title: 'Set up export', body: '', head: branch, base: 'trunk', draft: false, sha: commit })
    k.store.record(task.id, {
      branch, baseCommit: base, factoryVersion: 'v', state: 'in_review', pullRequest: `https://github.com/${REPO}/pull/9`,
      events: [{ type: 'visit.started', visit: 'build#1', runId: 'r' }, { type: 'visit.finished', visit: 'build#1', output: {}, commit, usage: { tokens: 50, usd: 0.5 } }, { type: 'pull_request.opened', url: '', draft: false }],
    })
    return { id: task.id, commit }
  }

  it('starts once the pull request is merged, from code that has it', async () => {
    const { id, commit } = await blockerInReview()
    await intake.check()
    expect(waiting()).toMatchObject({ state: 'blocked', reason: `It waits for ${REPO}#1` })
    // An issue can be closed before the code is there.
    change(1, { state: 'closed' })
    await intake.check()
    await runner.follow()
    expect(waiting().state).toBe('blocked')

    intake.close()
    runner.close()
    start()
    github.git(REPO, 'update-ref', 'refs/heads/trunk', commit)
    github.change(9, { state: 'closed', merged: true })
    await runner.follow()
    await runner.idle()
    expect(waiting()).toMatchObject({ state: 'waiting', reason: 'Is this plan right?', baseCommit: commit, blockedBy: [] })
    expect(existsSync(path.join(k.worktree(waiting().id), 'export.txt'))).toBe(true)
    const merged = k.store.history(id).find(({ type }) => type === 'pull_request.merged')
    expect(merged).toMatchObject({ outcome: { rounds: 0, usage: { tokens: 50, usd: 0.5 }, workMs: expect.any(Number), openMs: expect.any(Number), totalMs: expect.any(Number) } })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('comes to you when the pull request is closed, and starts when you say so', async () => {
    const { id } = await blockerInReview()
    await intake.check()
    github.change(9, { state: 'closed' })
    await runner.follow()
    expect(k.store.history(id).find(({ type }) => type === 'pull_request.closed')).toMatchObject({ outcome: { rounds: 0 } })
    const held = waiting()
    expect(held).toMatchObject({ state: 'stuck', reason: `It waits for ${REPO}#1, whose task was cancelled: The pull request was closed without being merged.` })
    await intake.check()
    expect(waiting().position).toBe(held.position)
    expect(runner.helpFor(held)).toEqual({ canRetry: true, hasNextAgent: true, canAddRounds: false, startsAnyway: true })
    runner.retry(held.id, { position: held.position, by: 'lawrence' })
    await runner.idle()
    expect(waiting()).toMatchObject({ state: 'waiting', blockedBy: [] })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('waits for an issue that Kiln has no task for', async () => {
    await intake.check()
    await intake.check()
    expect(k.store.history(waiting().id).filter(({ type }) => type === 'state')).toHaveLength(1)
    change(1, { state: 'closed', stateReason: 'not_planned' })
    await intake.check()
    expect(waiting()).toMatchObject({ state: 'stuck', reason: `It waits for ${REPO}#1, which was closed without being done` })
    change(1, { stateReason: 'completed' })
    change(2, { body: 'New text' })
    await intake.check()
    await runner.idle()
    expect(waiting()).toMatchObject({ state: 'waiting', text: 'New text' })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('comes to you when a loop appears later or the label goes, and goes on once that is undone', async () => {
    await intake.check()
    change(1, { blockedBy: [`${REPO}#2`] })
    await intake.check()
    expect(waiting()).toMatchObject({ state: 'stuck', reason: `These wait for each other, so none of them can start: ${REPO}#2 → ${REPO}#1 → ${REPO}#2` })
    change(1, { blockedBy: [] })
    await intake.check()
    expect(waiting().state).toBe('blocked')
    change(2, { labels: [] })
    await intake.check()
    expect(waiting()).toMatchObject({ state: 'stuck', reason: expect.stringContaining('no longer marked as ready') })
    change(2, { labels: ['ready'], blockedBy: [] })
    await intake.check()
    await runner.idle()
    expect(waiting().state).toBe('waiting')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('comes to you when the other task is cancelled, and a chain waits link by link', async () => {
    change(1, { labels: ['ready'], blockedBy: [`${REPO}#3`] })
    issues.push({ number: 3, title: 'Third', labels: [] })
    await intake.check()
    expect(k.store.list().map(({ state }) => state)).toEqual(['blocked', 'blocked'])
    await runner.cancel(named('Set up export').id)
    expect(waiting()).toMatchObject({ state: 'stuck', reason: expect.stringContaining('whose task was cancelled') })
  })
})

describe('findLoop', () => {
  const next = (links: Record<string, string>) => new Map(Object.entries(links).map(([from, to]) => [from, to.split('')]))
  it('names only the round trip', () => {
    expect(findLoop('a', next({ a: 'bc', b: 'd', c: 'd', d: '' }))).toBeUndefined()
    expect(findLoop('a', next({ a: 'b', b: 'cd', c: '', d: 'b' }))).toEqual(['b', 'd', 'b'])
    expect(findLoop('a', next({ a: 'a' }))).toEqual(['a', 'a'])
  })
})

describe('outcomeOf', () => {
  it('adds up the work of agents, also when a visit failed', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
    const history = [
      { type: 'added', at: at(0) },
      { type: 'visit.started', visit: 'build#1', at: at(1) },
      { type: 'visit.failed', visit: 'build#1', at: at(3), usage: { tokens: 5 } },
      { type: 'visit.started', visit: 'build#2', at: at(4) },
      { type: 'visit.finished', visit: 'build#2', at: at(8), usage: { tokens: 7, usd: 0.2 } },
      { type: 'pull_request.opened', at: at(10) },
      { type: 'round.started', round: 1, at: at(20) },
    ] as unknown as HistoryEntry[]
    const minutes = (count: number) => count * 60_000
    expect(outcomeOf(history, Date.parse(at(30)))).toEqual({ rounds: 1, usage: { tokens: 12, usd: 0.2 }, workMs: minutes(6), openMs: minutes(20), totalMs: minutes(30) })
  })
})
