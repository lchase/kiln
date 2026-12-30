import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Repositories } from '../../src/run/repos.js'
import type { TaskEvent } from '../../src/task.js'
import { REPO, setup } from './setup.js'

describe('sets of past tasks', () => {
  let k: ReturnType<typeof setup>
  let repositories: Repositories
  let set: number
  beforeEach(() => {
    k = setup()
    repositories = new Repositories(path.join(k.home, 'repos'), { [REPO]: k.repo })
    set = k.runner.past.create('Small fixes')
  })
  afterEach(async () => {
    k.runner.close()
    await k.runner.idle()
    k.store.close()
  })

  const copy = () => path.join(k.home, 'repos', `${REPO}.git`)
  const inCopy = (...args: string[]) => execFileSync('git', ['-C', copy(), ...args], { encoding: 'utf8' }).trim()
  const head = () => k.git('rev-parse', 'HEAD')
  const commit = (name: string, message = name) => {
    writeFileSync(path.join(k.repo, name), `${message}\n`)
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', message)
    return head()
  }
  const listed = async () => (await k.runner.past.list()).find(({ id }) => id === set)!.tasks

  /** A task with two commits, the main branch moving on in between, merged as pull request #7. */
  async function merged(how: 'squash' | 'merge' | 'rebase' = 'squash', before: TaskEvent[] = [], { lateCommit = false } = {}) {
    const start = head()
    const id = k.add('Export notes')
    const { branch, base } = await repositories.createWorktree(REPO, id, k.worktree(id))
    const work = async (name: string) => {
      writeFileSync(path.join(k.worktree(id), name), `${name}\n`)
      return repositories.commit(REPO, k.worktree(id), `build: ${name}`)
    }
    const first = await work('a.txt')
    k.store.record(id, { branch, baseCommit: base, factoryVersion: 'v', state: 'running', events: [...before, { type: 'visit.finished', visit: 'build#1', output: {}, commit: first }] })
    let newest = base
    if (how !== 'rebase') {
      commit('other.txt')
      const found = (await repositories.mergeMain(REPO, k.worktree(id), base, first))!
      newest = found.base
      k.store.record(id, { baseCommit: found.base, events: [{ type: 'main.merged', visit: 'update#1', commit: found.commit, base: found.base, branch: found.branch }] })
    }
    let last = await work('b.txt')
    k.store.record(id, { events: [{ type: 'visit.finished', visit: 'fix#1', output: {}, commit: last }] })
    k.git('fetch', '--quiet', copy(), branch)
    k.git('update-ref', 'refs/pull/7/head', 'FETCH_HEAD')
    if (lateCommit) {
      k.git('checkout', '--quiet', '-b', 'late', 'FETCH_HEAD')
      last = commit('late.txt')
      k.git('update-ref', 'refs/pull/7/head', last)
      k.git('checkout', '--quiet', 'trunk')
    }
    // Something else is merged first, so the change isn't on top of what the pull request had.
    commit('unrelated.txt')
    if (how === 'merge') k.git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request #7', 'refs/pull/7/head')
    else if (how === 'rebase') k.git('cherry-pick', `${base}..refs/pull/7/head`)
    else {
      k.git('merge', '--quiet', '--squash', 'refs/pull/7/head')
      k.git('commit', '--quiet', '-m', 'Export notes (#7)')
    }
    k.store.record(id, { pullRequest: `https://github.com/${REPO}/pull/7`, state: 'done', events: [{ type: 'pull_request.merged', commit: head() }] })
    return { id, start, newest, last }
  }

  it.each(['squash', 'merge', 'rebase'] as const)('keeps where a task started and what was merged, after a %s', async (how) => {
    const { id, start, newest, last } = await merged(how)
    expect(await k.runner.past.add(set, [id])).toEqual([])
    const [task] = await listed()
    expect(task).toMatchObject({ id, title: 'Export notes', repo: REPO, text: 'Use {{ braces }}.', start, change: { from: newest, to: last }, answers: [] })
    expect(task).not.toHaveProperty('problem')
    expect(inCopy('diff', '--name-only', task!.change.from, task!.change.to).split('\n')).toEqual(['a.txt', 'b.txt'])
  })

  it('has what somebody added right before the merge', async () => {
    const { id, last } = await merged('squash', [], { lateCommit: true })
    await k.runner.past.add(set, [id])
    expect((await listed())[0]!.change.to).toBe(last)
  })

  it('still has the code when its branches are gone and git cleaned up, and lets go of it afterwards', async () => {
    const { id, last } = await merged()
    await k.runner.past.add(set, [id])
    const other = k.runner.past.create('Others')
    await k.runner.past.add(other, [id])
    const cleanUp = () => {
      rmSync(k.worktree(id), { recursive: true, force: true })
      inCopy('worktree', 'prune')
      for (const ref of inCopy('for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/kiln2/pull').split('\n').filter(Boolean)) inCopy('update-ref', '-d', ref)
      inCopy('reflog', 'expire', '--expire=now', '--all')
      inCopy('gc', '--quiet', '--prune=now')
    }
    k.git('update-ref', '-d', 'refs/pull/7/head')
    cleanUp()
    expect((await listed())[0]).not.toHaveProperty('problem')
    expect(inCopy('show', `${last}:b.txt`)).toBe('b.txt')

    // The other set still needs it.
    await k.runner.past.takeOut(set, id)
    cleanUp()
    expect((await k.runner.past.list())[1]!.tasks[0]).not.toHaveProperty('problem')
    await k.runner.past.remove(other)
    cleanUp()
    expect(() => inCopy('cat-file', '-e', last)).toThrow()
    expect(k.store.sets()).toMatchObject([{ id: set, tasks: [] }])
    expect(k.store.get(id)).toMatchObject({ state: 'done' })
  })

  it('keeps your answers, but none from after the pull request', async () => {
    const { id } = await merged('squash', [
      { type: 'question.asked', visit: 'plan#1', question: 'Which format?', options: ['CSV', 'JSON'] },
      { type: 'question.answered', visit: 'plan#1', answer: 'CSV', by: 'me' },
      { type: 'ticket.accepted', visit: 'check#1', by: 'me', note: 'Keep it small' },
      { type: 'round.started', round: 1, commit: 'c' },
      { type: 'question.asked', visit: 'round1/fix#1', question: 'Rename exportNotes?', options: ['Yes', 'No'] },
      { type: 'question.answered', visit: 'round1/fix#1', answer: 'Yes', by: 'me' },
    ])
    await k.runner.past.add(set, [id])
    expect((await listed())[0]).toMatchObject({ answers: [{ visit: 'plan#1', question: 'Which format?', answer: 'CSV' }], accepted: { visit: 'check#1', note: 'Keep it small' } })
  })

  it('says why a task can not be in a set, and adds the rest', async () => {
    const { id } = await merged()
    const unfinished = k.add('Not done')
    const cancelled = k.add('Not merged')
    k.store.record(cancelled, { state: 'cancelled' })
    const review = k.store.add({ source: 'review', dedupeKey: 'r', repo: REPO, title: 'Theirs', text: '', workflow: 'w', pull: { number: 1, author: 'maria', into: 'trunk' } }).task.id
    k.store.record(review, { state: 'done' })
    expect(await k.runner.past.add(set, [unfinished, cancelled, review, 99, id])).toEqual([
      { id: unfinished, title: 'Not done', why: "It hasn't ended yet" },
      { id: cancelled, title: 'Not merged', why: expect.stringContaining('Nothing of it was merged') },
      { id: review, title: 'Theirs', why: expect.stringContaining("somebody else's pull request") },
      { id: 99, title: 'Task 99', why: 'There is no such task' },
    ])
    expect((await listed()).map((task) => task.id)).toEqual([id])
  })

  it("says why a task can't be run any more", async () => {
    const { id, start } = await merged()
    await k.runner.past.add(set, [id])
    k.store.record(id, { events: [{ type: 'pull_request.looked_back', undone: { how: 'rewritten' }, isFinal: true }] })
    expect((await listed())[0]).toMatchObject({ undone: { how: 'rewritten' } })
    k.store.record(id, { events: [{ type: 'undone.excused', by: 'me', isExcused: true }] })
    expect((await listed())[0]).not.toHaveProperty('undone')

    rmSync(copy(), { recursive: true })
    expect((await listed())[0]).toMatchObject({ problem: `Kiln's copy of ${REPO} doesn't have commit ${start.slice(0, 7)} any more, which it started from` })
  })

  it('wants a name of its own for each set', () => {
    expect(() => k.runner.past.create(' small FIXES ')).toThrow('already a set called')
    expect(() => k.runner.past.create('  ')).toThrow('needs a name')
    expect(() => k.runner.past.create('x'.repeat(81))).toThrow('at most 80')
    k.runner.past.rename(set, 'Small Fixes')
    expect(k.store.sets()).toMatchObject([{ name: 'Small Fixes' }])
  })
})
