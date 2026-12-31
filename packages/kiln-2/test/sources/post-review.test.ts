import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftOf, postFor } from '../../src/posted-review.js'
import type { ReviewAnswer, TaskRunner } from '../../src/run/runner.js'
import { startServer } from '../../src/server.js'
import { GitHubApi } from '../../src/github.js'
import { createSources } from '../../src/sources/index.js'
import { Intake } from '../../src/sources/intake.js'
import { copyExample } from '../factory/helpers.js'
import { REPO, setup } from '../run/setup.js'
import { startFakeGitHub } from './fake-github.js'

const STAGE = `  stages:
    look:
      worker: planner
      prompt: Look.
      x-kiln: { artifacts: { look: { schema: schemas/look.json } } }
      gates:
        post_ok:
          prompt: Post it?
          outputs: Post or not.
          x-kiln: { post: { comments: look.comments, opening: look.opening, summary: look.summary, earlier: look.earlier } }
      to:
        - { stage: end, when: Always., x-kiln: { otherwise: true, pullRequest: false, outcome: Reviewed } }
`
const text = { type: 'string' }
const item = { type: 'object', required: ['file', 'line', 'text'], properties: { file: text, line: { type: 'integer' }, text, kind: text } }
const SCHEMA = { type: 'object', required: ['summary', 'opening', 'comments', 'earlier'], properties: { earlier: { type: 'array', items: { type: 'object', required: ['comment', 'fixed', 'why'], properties: { comment: { type: 'integer' }, fixed: { type: 'boolean' }, why: text } } }, summary: text, opening: text, comments: { type: 'array', items: item } } }

const LOOK = {
  summary: 'It shouts.',
  opening: 'Thanks!',
  earlier: [] as { comment: number; fixed: boolean; why: string }[],
  comments: [
    { kind: 'Bug', file: 'code.txt', line: 10, text: 'This is wrong, @maria.' },
    { kind: 'Small', file: './added.txt', line: 1, text: 'A name would help.' },
  ],
}
const OPEN = 'look#1/post_ok'

describe('posting a review', () => {
  let k: ReturnType<typeof setup>
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let runner: TaskRunner
  let intake: Intake
  let work: string
  /** Called once the pull request is there. */
  let before = () => {}

  const git = (...args: string[]) => execFileSync('git', ['-C', work, '-c', 'user.name=Maria', '-c', 'user.email=maria@example.com', ...args], { encoding: 'utf8' }).trim()
  /** A new commit of the pull request, in which the agent answers this. */
  const push = (looks: object[], files: Record<string, string>, ...force: string[]) => {
    const fixtures = path.join(work, 'test', 'fixtures', 'look')
    mkdirSync(fixtures, { recursive: true })
    writeFileSync(path.join(fixtures, 'work.json'), JSON.stringify(looks.map((look) => ({ output: { look }, tokens: { input: 1, output: 1 } }))))
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(work, name), content)
    git('add', '-A')
    git('commit', '--quiet', '-m', 'change', ...(force.length > 0 ? ['--amend'] : []))
    git('push', '--quiet', ...force, 'origin', 'change')
    const sha = git('rev-parse', 'HEAD')
    github.git(REPO, 'update-ref', 'refs/pull/1/head', sha)
    return sha
  }
  const task = () => k.store.byKey(`review:${REPO}#1`)!
  const reviews = () => (github.pulls[0]!.reviews ?? []) as { body: string; commit_id: string; event: string; comments: object[] }[]
  const answer = (more: Partial<ReviewAnswer> = {}) => runner.answerReview(task().id, { approval: OPEN, answer: 'post', by: 'ann', opening: 'Thanks!', comments: LOOK.comments.map(({ text }, index) => ({ index, text })), ...more })
  const lastTold = () => {
    // Run ids only count whole seconds, so their names don't tell which of two visits came last.
    const started = k.store.history(task().id).filter((entry) => entry.type === 'visit.started').at(-1) as { runId: string }
    return readFileSync(path.join(k.home, 'tasks', String(task().id), 'visits', `${started.runId}.json`), 'utf8')
  }
  const start = async (looks: object[] = [LOOK]) => {
    const sha = push(looks, { 'code.txt': LINES.replace('line 10\n', 'LINE 10\n'), 'added.txt': 'new\n' })
    github.pulls.push({ number: 1, title: 'Shout', body: '', head: 'change', base: 'trunk', draft: false, sha, author: 'maria', reviewers: ['lawrence'] })
    before()
    await intake.check()
    runner.wake()
    await runner.idle()
    return sha
  }

  beforeEach(async () => {
    before = () => {}
    k = setup()
    writeFileSync(path.join(k.repo, 'code.txt'), LINES)
    k.git('add', '-A')
    k.git('commit', '--quiet', '-m', 'code')
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('  stages:\n', () => STAGE))
    writeFileSync(path.join(k.factoryDir, 'schemas', 'look.json'), JSON.stringify(SCHEMA))
    mkdirSync(path.join(k.factoryDir, 'automations', 'reviews'), { recursive: true })
    writeFileSync(path.join(k.factoryDir, 'automations', 'reviews', 'automation.md'), '---\nstage: look\ntriggers:\n  - { provider: github, event: pull_request_review_requested }\n---\n')
    github = await startFakeGitHub({})
    github.writers.push('maria')
    github.host(REPO, k.repo)
    work = path.join(k.home, 'work')
    execFileSync('git', ['clone', '--quiet', github.gitDir(REPO), work])
    git('checkout', '--quiet', '-b', 'change')
    const api = new GitHubApi({ api: github.url, token: async () => github.token })
    runner = k.newRunner({ repos: { [REPO]: github.gitDir(REPO) }, github: api })
    intake = new Intake({ store: k.store, runner, ...createSources({}, api) })
  })
  afterEach(async () => {
    intake.close()
    runner.close()
    k.runner.close()
    k.store.close()
    await github.close()
  })

  it('posts nothing before you agree, and then one review as you left it', async () => {
    const sha = await start()
    expect(task()).toMatchObject({ state: 'waiting' })
    expect(github.written).toEqual([])
    const draft = draftOf(k.store.history(task().id), 'look#1', postFor(runner.stagesOf(task()), OPEN)!)
    expect(draft).toEqual({ ...LOOK, comments: [LOOK.comments[0], { ...LOOK.comments[1], file: 'added.txt' }] })

    await answer({ comments: [{ index: 0, text: 'This is wrong, @maria, see #4.' }] })
    await runner.idle()
    expect(github.written).toEqual([`POST /repos/${REPO}/pulls/1/reviews`])
    const [review] = reviews()
    expect(review).toMatchObject({ event: 'COMMENT', commit_id: sha, comments: [{ path: 'code.txt', line: 10, side: 'RIGHT' }] })
    expect(review!.comments).toHaveLength(1)
    expect(JSON.stringify(review!.comments)).not.toMatch(/ @maria| #4/)
    expect(review!.body).toMatch(/^Thanks!\n\n_This review comes from Kiln\./)
    expect(task()).toMatchObject({ state: 'done', outcome: 'Reviewed', reason: 'Kiln posted your review of pull request #1, with 1 comment.' })
    expect(k.store.history(task().id)).toContainEqual(expect.objectContaining({ type: 'approval.answered', answer: 'approve', by: 'ann', posted: expect.objectContaining({ commit: sha, url: expect.stringContaining('/review/0') }) }))
    await expect(answer()).rejects.toThrow('ann already approved this')
  })

  it('can end without posting', async () => {
    await start([{ ...LOOK, opening: '', comments: [] }])
    await expect(answer({ opening: ' ', comments: [] })).rejects.toThrow('there is nothing to post')
    await answer({ answer: 'nothing', comments: undefined })
    await runner.idle()
    expect(github.written).toEqual([])
    expect(task()).toMatchObject({ state: 'done', reason: 'Kiln read pull request #1, and posted nothing.' })
  })

  it('sends back a comment on a line that the change does not show', async () => {
    const at = (file: string, line: number) => ({ file, line, text: 'Hm.' })
    await start([{ ...LOOK, comments: [at('code.txt', 2), at('README.md', 1), at('code.txt', 13)] }])
    const told = k.store.history(task().id).flatMap((entry) => (entry.type === 'visit.refused' ? [entry.reason] : []))
    expect(told[0]!.split('\n')).toEqual([expect.stringMatching(/line 2 of "code\.txt" isn't in the change\. These are: 7 to 13\./), expect.stringMatching(/doesn't change "README\.md"/)])
    expect(task()).toMatchObject({ state: 'failed' })
  })

  it('says so when new commits came in, and posts once you have seen them', async () => {
    const sha = await start()
    expect(await runner.pullNews(task())).toBeUndefined()
    const newer = push([LOOK], { 'more.txt': 'more\n' })
    expect(await runner.pullNews(task())).toEqual({ commit: newer, commits: 1 })
    await expect(answer()).rejects.toThrow('New commits came in while you read')
    const newest = push([LOOK], { 'more.txt': 'other\n' }, '--force')
    expect(await runner.pullNews(task())).toEqual({ commit: newest, commits: 1 })
    await expect(answer({ seen: newer })).rejects.toThrow('New commits')
    expect(github.written).toEqual([])
    await answer({ seen: newest })
    // The lines are those of the code that was read.
    expect(reviews()).toMatchObject([{ commit_id: sha }])
  })

  it('looks again also when the history was rewritten', async () => {
    await start()
    const newest = push([LOOK], { 'added.txt': 'newer\n' }, '--force')
    expect(await runner.pullNews(task())).toEqual({ commit: newest })
    await answer({ answer: 'again', note: '', comments: [] })
    await runner.idle()
    expect(task().state).toBe('waiting')
    expect(await runner.pullNews(task())).toBeUndefined()
    expect(readFileSync(path.join(k.worktree(task().id), 'added.txt'), 'utf8')).toBe('newer\n')
  })

  it('refuses a closed pull request', async () => {
    await start()
    github.change(1, { state: 'closed', merged: true })
    expect(await runner.pullNews(task())).toMatchObject({ ended: 'merged' })
    await expect(answer()).rejects.toThrow('was merged, so nothing was posted')
    expect(github.written).toEqual([])
  })

  it('looks again at the newest code, and is told what you dropped and rewrote', async () => {
    await start()
    const second = { ...LOOK, comments: [{ file: 'more.txt', line: 1, text: 'New.' }] }
    const newer = push([second], { 'more.txt': 'more\n' })
    await answer({ answer: 'again', note: 'Look at the names.', comments: [{ index: 0, text: 'Rather this.' }] })
    await runner.idle()
    expect(task()).toMatchObject({ state: 'waiting' })
    expect(github.written).toEqual([])
    expect(existsSync(path.join(k.worktree(task().id), 'more.txt'))).toBe(true)
    const told = lastTold()
    expect(told).toContain('Look at the names.')
    expect(told).toContain('added.txt:1: A name would help.')
    expect(told).toContain('code.txt:10: Rather this.')
    expect(told).not.toContain('Fix what was wrong')
    await answer({ approval: 'look#2/post_ok', comments: [{ index: 0, text: 'New.' }] })
    expect(reviews()).toMatchObject([{ commit_id: newer, comments: [{ path: 'more.txt' }] }])
  })

  it('stays open when GitHub refuses it, and posts nothing twice after a lost answer', async () => {
    await start()
    github.refusesReview = 'Line could not be resolved'
    await expect(answer()).rejects.toThrow(/^Nothing was posted\. .*Line could not be resolved/)
    expect(task().state).toBe('waiting')
    github.refusesReview = undefined
    github.losesReview = true
    await expect(answer()).rejects.toThrow()
    expect(task().state).toBe('waiting')
    await answer()
    expect(reviews()).toHaveLength(1)
    await runner.idle()
    expect(task().state).toBe('done')
  })

  it('posts once when you press twice', async () => {
    await start()
    const both = await Promise.allSettled([answer(), answer()])
    expect(both.map(({ status }) => status)).toEqual(['fulfilled', 'rejected'])
    expect(reviews()).toHaveLength(1)
  })

  it('is not cancelled because GitHub drops the request once the review is there', async () => {
    await start()
    vi.spyOn(runner, 'wake').mockImplementation(() => {})
    await answer()
    github.change(1, { reviewers: [] })
    await intake.check()
    expect(task().state).not.toBe('cancelled')
  })

  /** The author asks again, and Kiln looks. */
  const askAgain = async () => {
    github.askForReview(1)
    await intake.check()
    runner.wake()
    await runner.idle()
  }

  it('reviews again only when the author asks, in the same task', async () => {
    const first = await start()
    await answer({ comments: [{ index: 0, text: 'This is wrong.' }] })
    await runner.idle()
    const looks = { ...LOOK, comments: [{ file: 'more.txt', line: 1, text: 'New.' }], earlier: [{ comment: 6000, fixed: true, why: 'It is right now.' }] }
    const second = push([looks], { 'more.txt': 'more\n' })
    await intake.check()
    expect(task().state).toBe('done')

    github.change(1, { title: 'Whisper', lineComments: [...github.pulls[0]!.lineComments!, { in_reply_to_id: 6000, body: 'Done, thanks.' }] })
    await askAgain()
    expect(k.store.list()).toHaveLength(1)
    expect(task()).toMatchObject({ state: 'waiting', title: 'Whisper' })
    const told = lastTold()
    expect(told).toContain(`git diff ${first} ${second}`)
    expect(told).toContain('### Comment 6000')
    expect(told).toContain('This is wrong.')
    expect(told).toContain('Done, thanks.')
    // Dropped the first time, so it isn't to come back.
    expect(told).toMatch(/chose not to post[^]*A name would help/)
    expect(told).not.toContain('What earlier stages produced')
    expect(told).not.toContain('kiln2: review')

    await expect(answer()).rejects.toThrow('already approved')
    await answer({ approval: 'look#2/post_ok', comments: [{ index: 0, text: 'New.' }] })
    await runner.idle()
    expect(reviews()).toMatchObject([{ commit_id: first }, { commit_id: second }])
    expect(task()).toMatchObject({ state: 'done', reason: expect.stringContaining('with 1 comment') })
  })

  it('may ask you as many questions in each review', async () => {
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('x-kiln: { artifacts: { look:', 'x-kiln: { maxQuestions: 1, artifacts: { look:'))
    await start()
    const { id } = task()
    const mayAsk = () => lastTold().includes('Only when you stop to ask.')
    expect(mayAsk()).toBe(true)
    k.store.record(id, { events: [{ type: 'question.asked', visit: 'look#1', question: 'Is this public?', options: [], usage: { tokens: 0 } }] as never })
    await answer({ answer: 'nothing' })
    await runner.idle()
    push([LOOK], { 'more.txt': 'more\n' })
    await askAgain()
    expect(task().state).toBe('waiting')
    expect(mayAsk()).toBe(true)
  })

  it('does not start again for a request that it already answered with nothing', async () => {
    await start()
    await answer({ answer: 'nothing' })
    await runner.idle()
    expect(github.pulls[0]!.reviewers).toEqual(['lawrence'])
    github.change(1, { events: [{ event: 'review_requested', created_at: '2026-01-01T00:00:00Z', requested_reviewer: { login: 'lawrence' } }] })
    await intake.check()
    expect(task().state).toBe('done')
    k.store.pauseKind('review/reviews', true)
    await askAgain()
    expect(task().state).toBe('done')
    expect(intake.status()[0]).toMatchObject({ held: 1 })
    k.store.pauseKind('review/reviews', false)
    await intake.check()
    expect(task().state).not.toBe('done')
  })

  it('reviews all of it when the history was rewritten', async () => {
    await start()
    await answer({ comments: [] })
    await runner.idle()
    const sha = push([LOOK], { 'added.txt': 'newer\n' }, '--force')
    await askAgain()
    expect(task()).toMatchObject({ state: 'waiting' })
    expect(lastTold()).toContain('Its history was rewritten since')
    await answer({ approval: 'look#2/post_ok' })
    expect(reviews()[1]).toMatchObject({ commit_id: sha })
  })

  it('goes on after one that was cut off, and forgets its question', async () => {
    await start()
    github.change(1, { reviewers: [] })
    await intake.check()
    expect(task().state).toBe('cancelled')
    await askAgain()
    expect(task().state).toBe('waiting')
    await expect(answer()).rejects.toThrow('has no approval "look#1/post_ok"')
    await answer({ approval: 'look#2/post_ok' })
    expect(reviews()).toHaveLength(1)
  })

  it('reads what you said on GitHub yourself, before the first review too', async () => {
    const mine = { user: { login: 'Lawrence', type: 'User' } }
    before = () => github.change(1, {
      reviews: [{ ...mine, state: 'COMMENTED', body: 'Needs a test.', commit_id: 'f'.repeat(40), submitted_at: '2026-01-05T00:00:00Z' }, { ...mine, state: 'PENDING', body: 'Not sent.' }],
      lineComments: [{ ...mine, id: 40, path: 'code.txt', line: null, original_line: 3, body: 'Why this?' }, { id: 41, path: 'code.txt', line: 1, body: 'From somebody else.' }],
      comments: [{ ...mine, body: 'I look on Monday.' }],
      resolved: [40],
    })
    await start([{ ...LOOK, earlier: [{ comment: 40, fixed: false, why: 'Still there.' }] }])
    expect(task()).toMatchObject({ state: 'waiting' })
    const told = lastTold()
    for (const words of ['Needs a test.', 'I look on Monday.', 'On `code.txt`, line 3 as it was then. Somebody marked it as resolved', 'Its history was rewritten']) expect(told).toContain(words)
    for (const words of ['Not sent.', 'From somebody else.']) expect(told).not.toContain(words)
  })

  it('sends back a review that leaves out an earlier comment', async () => {
    await start()
    await answer({ comments: [{ index: 0, text: 'This is wrong.' }] })
    await runner.idle()
    push([{ ...LOOK, earlier: [{ comment: 7, fixed: true, why: 'x' }] }], { 'more.txt': 'more\n' })
    await askAgain()
    const refused = k.store.history(task().id).find((entry) => entry.type === 'visit.refused')
    expect(refused).toMatchObject({ reason: "look.earlier.comment leaves out comment 6000.\nlook.earlier.comment has comment 7, which isn't one of the earlier comments." })
  })

  it('starts again by the link', async () => {
    await start()
    expect(await intake.handOver(`https://github.com/${REPO}/pull/1`)).toMatchObject({ result: 'already added' })
    await answer({ answer: 'nothing' })
    await runner.idle()
    expect(await intake.handOver(`https://github.com/${REPO}/pull/1`)).toMatchObject({ result: 'asked again', task: { id: task().id, pull: { byHand: true } } })
    await runner.idle()
    expect(task().state).toBe('waiting')
    expect(lastTold()).toContain('There are no new commits since.')
  })

  it('takes answers through the API', async () => {
    await start()
    const uiDir = path.join(k.home, 'ui')
    mkdirSync(uiDir)
    writeFileSync(path.join(uiDir, 'index.html'), '')
    const server = await startServer({ port: 0, uiDir, api: { store: k.store, runner, intake, user: 'ann' } })
    const ask = async (action: string, body?: object) => {
      const res = await fetch(`${server.url}/api/tasks/${task().id}/${action}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as object }
    }
    expect(await ask('pull-news')).toEqual({ status: 200, body: {} })
    expect(await ask('review', { approval: OPEN, answer: 'approve' })).toMatchObject({ status: 400 })
    expect(await ask('review', { approval: OPEN, answer: 'post', comments: [{ index: 5, text: 'x' }] })).toMatchObject({ status: 400 })
    push([LOOK], { 'more.txt': 'more\n' })
    expect(await ask('review', { approval: OPEN, answer: 'post', opening: 'Hi' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('New commits') } })
    github.broken = { status: 503 }
    expect(await ask('pull-news')).toMatchObject({ status: 502 })
    github.broken = undefined
    expect(await ask('review', { approval: OPEN, answer: 'nothing' })).toMatchObject({ status: 200, body: { task: { id: task().id } } })
    await server.close()
  })
})

const LINES = Array.from({ length: 30 }, (_, index) => `line ${index + 1}\n`).join('')

describe('an approval to post', () => {
  const problems = (from: string, to: string) => {
    const factory = copyExample('ticket-to-pr')
    factory.replace('factory.yaml', from, to)
    return factory.problems().filter((problem) => problem.startsWith('factory.yaml'))
  }
  const post = 'post: { comments: comments.comments, opening'

  it('takes only fields of its own stage, of the right kind', () => {
    expect(problems(post, post)).toEqual([])
    expect(problems(post, 'post: { comments: comments.summary, opening')).toContainEqual(expect.stringMatching(/post\.comments/))
    expect(problems(post, 'post: { comments: review.findings, opening')).toContainEqual(expect.stringMatching(/post\.comments.*never produces "review"/))
    expect(problems(post, 'post: { opening')).not.toEqual([])
    expect(problems(post, `review: { criteria: ticket.criteria }\n            ${post}`)).not.toEqual([])
  })
})
