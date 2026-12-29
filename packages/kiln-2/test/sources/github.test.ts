import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { blockersInText } from '../../src/sources/blockers.js'
import { GitHubApi } from '../../src/github.js'
import { GitHubIssues, type GitHubOptions } from '../../src/sources/github.js'
import { SourceDownError } from '../../src/sources/source.js'
import { startFakeGitHub } from './fake-github.js'

const REPO = 'your-name/your-repo'
const { signal } = new AbortController()

describe('GitHubIssues', () => {
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let source: GitHubIssues
  beforeEach(async () => {
    github = await startFakeGitHub({ [REPO]: [] })
    source = new GitHubIssues({ label: 'ready', github: new GitHubApi({ api: github.url, token: async () => github.token }) })
  })
  afterEach(() => github.close())

  const downWith = async () => {
    const err = await source.list([REPO], signal).catch((caught: unknown) => caught)
    expect(err).toBeInstanceOf(SourceDownError)
    return err as SourceDownError
  }

  it('lists every page of open issues with the label, oldest first, and no pull requests', async () => {
    github.repos[REPO] = [
      ...Array.from({ length: 130 }, (_, index) => ({ number: index + 1 })),
      { number: 200, isPullRequest: true },
      { number: 201, state: 'closed' },
      { number: 202, labels: ['bug'] },
    ]
    const { items, problems } = await source.list([REPO], signal)
    expect(items).toHaveLength(130)
    expect(items[0]).toEqual({ changedAt: expect.any(String), key: `${REPO}#1`, title: 'Issue 1', url: `https://github.com/${REPO}/issues/1` })
    expect(problems).toEqual([])
  })

  it("names a repository it can't see, and lists the others", async () => {
    github.repos[REPO] = [{ number: 1 }]
    const { items, problems } = await source.list(['your-name/typo', REPO], signal)
    expect(items).toHaveLength(1)
    expect(problems).toEqual([expect.stringContaining('no repository your-name/typo')])
  })

  it('reads an issue as it is now', async () => {
    github.repos[REPO] = [{ number: 1, body: 'Text', labels: ['Ready'] }, { number: 2, state: 'closed' }, { number: 3, labels: [] }]
    expect(await source.read(`${REPO}#1`, signal)).toMatchObject({ repo: REPO, text: 'Text', blockedBy: [] })
    for (const number of [2, 3, 4]) expect(await source.read(`${REPO}#${number}`, signal)).toBeUndefined()
  })

  it("skips an issue whose author can't write to the repository", async () => {
    github.repos[REPO] = [{ number: 1, author: 'stranger' }, { number: 2, author: null }]
    expect((await source.read(`${REPO}#1`, signal))?.skip).toContain(`stranger wrote it, and can't write to ${REPO}. If you want it built`)
    expect((await source.read(`${REPO}#2`, signal))?.skip).toContain('account is gone')
  })

  it("finds blockers in GitHub's links and in the text", async () => {
    github.repos[REPO] = [
      { number: 1, state: 'closed' },
      { number: 2 },
      { number: 3, blockedBy: [`${REPO}#1`], body: '## Blocked by\n\n- #1\n- #2\n- #99\n' },
    ]
    expect((await source.read(`${REPO}#3`, signal))?.blockedBy).toEqual([
      { key: `${REPO}#1`, state: 'done' },
      { key: `${REPO}#2`, state: 'open' },
      { key: `${REPO}#99`, state: 'missing' },
    ])
  })

  it('explains missing and refused credentials, and uses new ones without a restart', async () => {
    const good = github.token
    github.token = ''
    expect((await downWith()).message).toContain('gh auth login')
    expect(github.asked).toEqual([])

    source = new GitHubIssues({ label: 'ready', github: new GitHubApi({ api: github.url, token: async () => current }) })
    github.token = good
    let current = 'expired-token'
    const refused = await downWith()
    expect(refused.message).toContain('refused your credentials')
    expect(refused.message).not.toContain('expired-token')
    current = good
    expect((await source.list([REPO], signal)).problems).toEqual([])
  })

  it('explains an outage and a used-up limit', async () => {
    github.broken = { status: 503, body: '<html>' }
    expect((await downWith()).message).toContain('503')
    const reset = Math.floor(Date.now() / 1000) + 600
    github.broken = { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } }
    expect((await downWith()).retryAt).toEqual(new Date(reset * 1000))
    github.broken = { status: 429, headers: { 'retry-after': '30' } }
    expect((await downWith()).retryAt).toBeInstanceOf(Date)

    source = new GitHubIssues({ label: 'ready', github: new GitHubApi({ api: 'http://127.0.0.1:1', token: async () => 'x' }) })
    expect((await downWith()).message).toContain("can't be reached")
  })
})

describe('status labels', () => {
  const statusLabels = { started: 'In progress', done: 'shipped' }
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  const labels = () => github.repos[REPO]?.[0]?.labels
  beforeEach(async () => {
    github = await startFakeGitHub({ [REPO]: [{ number: 1, labels: ['ready', 'bug'] }] })
  })
  afterEach(() => github.close())
  const reportOf = (options: Partial<GitHubOptions> = { statusLabels }) =>
    new GitHubIssues({ label: 'ready', github: new GitHubApi({ api: github.url, token: async () => github.token }), ...options }).report

  it('are off without names for them', () => {
    expect(reportOf({})).toBeUndefined()
  })

  it('replace each other and leave other labels alone', async () => {
    const report = reportOf()!
    expect(report.supported).toEqual(['started', 'done'])
    await report.send(`${REPO}#1`, 'started', signal)
    expect(labels()).toEqual(['ready', 'bug', 'In progress'])
    const { length } = github.written
    await report.send(`${REPO}#1`, 'started', signal)
    expect(github.written).toHaveLength(length)
    await report.send(`${REPO}#1`, 'done', signal)
    expect(labels()).toEqual(['ready', 'bug', 'shipped'])
    // It has no label for this one, but "shipped" would be wrong.
    await report.send(`${REPO}#1`, 'needs you', signal)
    expect(labels()).toEqual(['ready', 'bug'])
  })

  it('do nothing for an issue that was deleted', async () => {
    await reportOf()!.send(`${REPO}#7`, 'started', signal)
    expect(github.written).toEqual([])
  })

  it('must differ from each other and from the ready label', () => {
    expect(() => reportOf({ statusLabels: { started: 'Ready' } })).toThrow(/must all differ/)
  })
})

describe('blockersInText', () => {
  it.each([
    ['Blocked by #12', ['me/app#12']],
    ['**Blocked by:** #12, other/lib#3', ['me/app#12', 'other/lib#3']],
    ['- Blocked by: https://github.com/me/app/issues/7', ['me/app#7']],
    ['Blocked by:\n\n- #1\n- #2\n\nSee #3', ['me/app#1', 'me/app#2']],
    ['## Blocked by\n\n#1 and #2\n\n## Notes\n\n#3', ['me/app#1', 'me/app#2']],
    ['## Blocked by\n\nNone, can start at once', []],
    ['This was blocked by #4 before. Not blocked by #5', []],
    ['Fixes #9', []],
  ])('reads %j', (text, expected) => {
    expect(blockersInText(text, 'me/app')).toEqual(expected)
  })
})
