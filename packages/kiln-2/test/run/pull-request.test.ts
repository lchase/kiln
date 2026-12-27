import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GitHubApi } from '../../src/github.js'
import type { RunnerOptions } from '../../src/run/runner.js'
import { EXAMPLES } from '../factory/helpers.js'
import { startFakeGitHub } from '../sources/fake-github.js'
import { FAKE_YAK, REPO, setup, until } from './setup.js'

const OK = { approval: 'build#1/ship', answer: 'approve', by: 'lawrence' } as const

describe('the pull request after approval', () => {
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let kilns: { k: ReturnType<typeof setup>; runner: ReturnType<ReturnType<typeof setup>['newRunner']> }[]
  beforeEach(async () => {
    github = await startFakeGitHub({})
    kilns = []
  })
  afterEach(async () => {
    for (const { k, runner } of kilns) {
      runner.close()
      for (const { id } of k.store.list()) await runner.cancel(id)
      await runner.idle()
      k.store.close()
    }
    await github.close()
  })

  /** Kiln with a factory of one stage and an approval, working on a repository that the stand-in for GitHub has. */
  const start = (more: Partial<RunnerOptions> = {}) => {
    const k = setup()
    const text = readFileSync(path.join(EXAMPLES, 'simple', 'factory.yaml'), 'utf8')
    writeFileSync(path.join(k.factoryDir, 'factory.yaml'), text.replace('start: { to: plan }', 'start: { to: build }'))
    if (!github.repos[REPO]) github.host(REPO, k.repo)
    const options = {
      command: FAKE_YAK,
      repos: { [REPO]: `${github.url}/${REPO}.git` },
      github: new GitHubApi({ api: github.url, web: github.url, token: async () => github.token }),
      ...more,
    }
    const runner = k.newRunner(options)
    kilns.push({ k, runner })
    return { k, runner, options }
  }
  type Started = ReturnType<typeof start>

  /** Has a task done up to its approval. The agent leaves `child.pid`, which counts as its change. */
  const upToApproval = async ({ k, runner }: Started, id = k.add()) => {
    runner.wake()
    await until(() => existsSync(path.join(k.worktree(id), 'child.pid')))
    writeFileSync(path.join(k.worktree(id), 'release'), '')
    await until(() => k.store.get(id)?.state === 'waiting')
    return id
  }
  const approve = async ({ k, runner }: Started, id: number) => {
    runner.answer(id, OK)
    await runner.idle()
    return k.store.get(id)
  }
  const retry = async ({ k, runner }: Started, id: number) => {
    runner.retry(id, { position: k.store.get(id)!.position, by: 'lawrence' })
    await runner.idle()
    return k.store.get(id)
  }

  it('opens a draft once you approve, and pushes nothing before', async () => {
    const kiln = start()
    const id = await upToApproval(kiln)
    expect(github.branches(REPO)).toEqual([])
    expect(github.pulls).toEqual([])

    expect(await approve(kiln, id)).toMatchObject({ state: 'in_review', pullRequest: `https://github.com/${REPO}/pull/1` })
    const [pull] = github.pulls
    expect(pull).toMatchObject({ title: 'Fix export', head: 'kiln2/1', base: 'trunk', draft: true, body: 'built\n\n**Checks:** Kiln ran none on this change.' })
    expect(github.git(REPO, 'log', '--format=%s', 'trunk..kiln2/1')).toBe('build: Fix export')
    expect(kiln.k.store.history(id)).toContainEqual(expect.objectContaining({ type: 'pull_request.opened', draft: true }))
  })

  it('pushes nothing when you reject', async () => {
    const kiln = start()
    const id = await upToApproval(kiln)
    kiln.runner.answer(id, { ...OK, answer: 'reject', note: 'no' })
    await kiln.runner.idle()
    expect(github.branches(REPO)).toEqual([])
  })

  it('pushes nothing when the last approval came before the last change', async () => {
    const kiln = start()
    const file = path.join(kiln.k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace(/(prompt: Should[\s\S]*)to: end/, '$1to: polish\n    polish: { worker: builder, prompt: Polish it., to: end }'))
    const id = await upToApproval(kiln)
    writeFileSync(path.join(kiln.k.worktree(id), 'more.txt'), 'x')
    const done = await approve(kiln, id)
    expect(done).toMatchObject({ state: 'done', reason: expect.stringContaining('you approved nothing after the last change') })
    expect(github.branches(REPO)).toEqual([])
  })

  it('says why there is none for a repository that is only a folder here', async () => {
    const kiln = start()
    kiln.runner.close()
    const runner = kiln.k.newRunner({ ...kiln.options, repos: { [REPO]: kiln.k.repo } })
    kilns.push({ k: kiln.k, runner })
    const folder = { ...kiln, runner }
    const id = await upToApproval(folder)
    expect(await approve(folder, id)).toMatchObject({ state: 'done', reason: expect.stringContaining("which isn't GitHub") })
    expect(github.asked).toEqual([])
    kilns.shift()
  })

  it.each([
    ['before anything was pushed', () => void (github.broken = { status: 502 }), () => void (github.broken = undefined), 0],
    ['after the push', () => void (github.refusesPull = true), () => void (github.refusesPull = false), 1],
    ['once the pull request was there', () => void (github.losesAnswer = true), () => void (github.losesAnswer = false), 1],
  ])('leaves one pull request when it was cut off %s', async (_, cut, mend, branches) => {
    const kiln = start()
    const id = await upToApproval(kiln)
    cut()
    expect(await approve(kiln, id)).toMatchObject({ state: 'failed' })
    expect(github.branches(REPO)).toHaveLength(branches)
    expect(kiln.runner.helpFor(kiln.k.store.get(id)!)).toEqual({ canRetry: true, hasNextAgent: false, canAddRounds: false })

    mend()
    expect(await retry(kiln, id)).toMatchObject({ state: 'in_review', pullRequest: `https://github.com/${REPO}/pull/1` })
    expect(github.pulls).toHaveLength(1)
    expect(github.branches(REPO)).toEqual(['kiln2/1'])
  })

  it('finds its pull request again after a restart, even when it was merged and its branch is gone', async () => {
    const kiln = start()
    const id = await upToApproval(kiln)
    github.losesAnswer = true
    // Kiln stops before it hears back.
    github.onOpened = () => kiln.runner.close()
    kiln.runner.answer(id, OK)
    await kiln.runner.idle()
    expect(kiln.k.store.get(id)?.state).toBe('running')
    github.losesAnswer = false
    github.git(REPO, 'branch', '-D', 'kiln2/1')

    const runner = kiln.k.newRunner(kiln.options)
    kilns.push({ k: kiln.k, runner })
    kilns.shift()
    runner.wake()
    await runner.idle()
    expect(kiln.k.store.get(id)).toMatchObject({ state: 'in_review', pullRequest: `https://github.com/${REPO}/pull/1` })
    expect(github.pulls).toHaveLength(1)
    expect(github.branches(REPO)).toEqual([])
  })

  it("leaves the branch and pull request of another Kiln's task alone", async () => {
    const [one, other] = [start(), start()]
    await approve(one, await upToApproval(one))
    const first = github.git(REPO, 'rev-parse', 'kiln2/1')
    expect(await approve(other, await upToApproval(other))).toMatchObject({ pullRequest: `https://github.com/${REPO}/pull/2` })
    expect(github.git(REPO, 'rev-parse', 'kiln2/1')).toBe(first)
    expect(github.pulls.map(({ head }) => head)).toEqual(['kiln2/1', 'kiln2/1-2'])
  })

  it('explains a refused push, and tries again when you say so', async () => {
    const kiln = start()
    const id = await upToApproval(kiln)
    github.refusesPush = 'Permission to your-name/your-repo.git denied to someone.'
    const failed = await approve(kiln, id)
    expect(failed).toMatchObject({ state: 'failed' })
    expect(failed?.reason).toMatch(/^The branch kiln2\/1 couldn't be pushed\. Permission to your-name.*needs write access to contents and pull requests\.$/)
    expect(failed?.reason).not.toContain('\n')
    github.refusesPush = undefined
    expect(await retry(kiln, id)).toMatchObject({ state: 'in_review' })
  })

  it("explains a repository that GitHub doesn't show", async () => {
    const kiln = start()
    const id = await upToApproval(kiln)
    delete github.repos[REPO]
    expect((await approve(kiln, id))?.reason).toContain(`GitHub shows no repository ${REPO}`)
  })

  it('opens an ordinary one where GitHub has no drafts', async () => {
    const kiln = start()
    const id = await upToApproval(kiln)
    github.hasDrafts = false
    expect(await approve(kiln, id)).toMatchObject({ state: 'in_review' })
    expect(github.pulls).toMatchObject([{ draft: false }])
  })

  it('keeps its token out of everything an agent or another program can see', async () => {
    const before = process.env.GITHUB_TOKEN
    process.env.GITHUB_TOKEN = github.token = 'the-secret-token'
    try {
      const kiln = start()
      const id = await upToApproval(kiln)
      expect(readFileSync(path.join(kiln.k.worktree(id), 'env.json'), 'utf8')).not.toContain('GITHUB_TOKEN')
      expect(await approve(kiln, id)).toMatchObject({ state: 'in_review' })
      const encoded = Buffer.from('x-access-token:the-secret-token').toString('base64')
      for (const file of readdirSync(kiln.k.home, { recursive: true, withFileTypes: true })) {
        if (!file.isFile()) continue
        const text = readFileSync(path.join(file.parentPath, file.name), 'latin1')
        expect(text.includes('the-secret-token') || text.includes(encoded), file.name).toBe(false)
      }
    } finally {
      if (before === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = before
    }
  })
})
