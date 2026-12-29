import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { reviewOf, sourcesFor } from '../../src/review.js'
import { copyExample } from '../factory/helpers.js'
import { REPO, setup } from './setup.js'

let k: ReturnType<typeof setup> | undefined
afterEach(() => {
  k?.runner.close()
  k?.store.close()
  k = undefined
})

/** The example with stand-ins for the skills that it imports, so nothing is fetched from GitHub. */
function example() {
  const factory = copyExample('ticket-to-pr')
  const repos: Record<string, string> = {}
  for (const file of readdirSync(factory.file('imports'))) {
    const text = readFileSync(factory.file(`imports/${file}`), 'utf8')
    const [, source = '', commit = ''] = /source: (.+)@([\da-f]{40})/.exec(text) ?? []
    const [, folder = ''] = /path: (.+)/.exec(text) ?? []
    const names = /include: \[(.+)\]/.exec(text)?.[1]?.split(', ') ?? []
    const dir = (repos[source] = mkdtempSync(path.join(tmpdir(), 'kiln2-skills-')))
    for (const name of names) {
      mkdirSync(path.join(dir, folder, name), { recursive: true })
      writeFileSync(path.join(dir, folder, name, 'SKILL.md'), `---\nname: ${name}\n---\n\nA stand-in.\n`)
    }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim()
    git('init', '--quiet')
    git('add', '-A')
    git('commit', '--quiet', '-m', 'start')
    factory.replace(`imports/${file}`, commit, git('rev-parse', 'HEAD'))
  }
  return { root: factory.root, repos }
}

const FINDING = { severity: 'P1', lens: 'correctness', file: 'README.md', line: 1, problem: 'The name can be empty.', fix: 'Refuse it.' }
const review = (more: object = {}) => ({ verdict: 'pass', users_notice: true, users_notice_why: 'The export page changes.', findings: [], report: '## Smart Review', ...more })
const reading = { understood: 'Exports fail.', gaps: [] }
const backend = (frontend_left = false) => ({ change: { summary: 'Built the export.', files: [], frontend_left }, reading })
const frontend = { change: { summary: 'Built the page.', files: [] }, reading }
/** What the delivery lead says about where to begin. `none` is the backend. */
const begin = (to: 'build_frontend' | 'none') => ({ to, reason: 'The ticket says so.' })
const proof = (status: string, verdict = 'passed') => ({ verdict, entries: [{ criterion: 'saves', status, shows: 'It did.', files: [] }] })
const TICKET = { kind: 'feature', criteria: [{ id: 'saves', text: 'use {{ braces }}', test: 'The export page' }], missing: [] }

async function run(answers: Record<string, unknown[]>) {
  const { root, repos } = example()
  k = setup({ check_ticket: [TICKET], foreman: [begin('none')], build_backend: [backend()], build_frontend: [frontend], finish: ['Export works.'], ...answers }, {}, root)
  // `setup` leaves out the last approval, which this is about.
  copyFileSync(path.join(root, 'factory.yaml'), path.join(k.factoryDir, 'factory.yaml'))
  k.runner = k.newRunner({ repos: { [REPO]: k.repo, ...repos } })
  const id = k.add()
  k.runner.wake()
  await k.runner.idle()
  const history = k.store.history(id)
  const promptOf = (visit: string) => {
    const started = k!.store.history(id).find((entry) => entry.type === 'visit.started' && entry.visit === visit)
    return readFileSync(path.join(k!.home, 'tasks', String(id), 'visits', `${started?.type === 'visit.started' ? started.runId : visit}.json`), 'utf8')
  }
  return { id, history, task: k.store.get(id)!, promptOf, visits: history.flatMap((entry) => (entry.type === 'visit.started' ? [entry.visit.replace('delivery#1/', '')] : [])) }
}

describe('the ticket-to-pr example', () => {
  it('sends P0 and P1 findings back to be fixed, reviews again and asks for your approval', async () => {
    const t = await run({ review: [review({ verdict: 'backend', findings: [FINDING] })], 'review-2': [review()], proof: [proof('proven')] })
    expect(t.task).toMatchObject({ state: 'waiting', reason: 'Should this become a pull request?' })
    expect(t.visits).toEqual(['check_ticket#1', 'foreman#1', 'build_backend#1', 'review#1', 'build_backend#2', 'review#2', 'proof#1', 'finish#1'])
    expect(t.promptOf('delivery#1/build_backend#2')).toContain('The name can be empty.')
    for (const [visit, skill] of [['build_backend#1', 'implement'], ['review#1', 'smart-review'], ['proof#1', 'show-evidence']]) {
      expect(t.promptOf(`delivery#1/${visit}`)).toMatch(new RegExp(`/[\\w-]+:${skill} `))
    }
  }, 30_000)

  it('builds what is only on a screen in the frontend stage, with the design skill', async () => {
    const t = await run({ foreman: [begin('build_frontend')], review: [review()], proof: [proof('proven')] })
    expect(t.visits).toEqual(['check_ticket#1', 'foreman#1', 'build_frontend#1', 'review#1', 'proof#1', 'finish#1'])
    expect(t.promptOf('delivery#1/build_frontend#1')).toMatch(/\/[\w-]+:frontend-design /)
  }, 30_000)

  it('takes work with both parts through both stages, and only what needs fixing back to its own', async () => {
    const t = await run({
      build_backend: [backend(true)],
      review: [review({ verdict: 'frontend', findings: [FINDING] })],
      'review-2': [review()],
      'review-3': [review()],
      proof: [proof('failed', 'backend')],
      'build_backend-2': [backend(false)],
      'proof-2': [proof('proven')],
    })
    expect(t.visits).toEqual([
      'check_ticket#1', 'foreman#1', 'build_backend#1', 'build_frontend#1', 'review#1',
      'build_frontend#2', 'review#2', 'proof#1',
      'build_backend#2', 'review#3', 'proof#2', 'finish#1',
    ])
    expect(t.promptOf('delivery#1/build_frontend#1')).toContain('Built the export.')
    expect(t.promptOf('delivery#1/build_frontend#2')).toContain('The name can be empty.')
  }, 30_000)

  it('has the delivery lead read your note when you send it back', async () => {
    const t = await run({ review: [review()], proof: [proof('proven')] })
    k!.runner.answer(t.id, { approval: 'finish#1/ship', answer: 'revise', by: 'lawrence', note: 'The button is too small.' })
    await k!.runner.idle()
    expect(t.promptOf('delivery#2/foreman#1')).toContain('The button is too small.')
  }, 30_000)

  it('leaves out the proof when nobody could notice the change, and keeps the reason', async () => {
    const t = await run({ review: [review({ users_notice: false, users_notice_why: 'Only names inside the code changed.' })] })
    expect(t.visits).toEqual(['check_ticket#1', 'foreman#1', 'build_backend#1', 'review#1', 'finish#1'])
    expect(t.promptOf('finish#1')).toContain('Only names inside the code changed.')
  }, 30_000)

  it('sends the work back when a criterion is not met, and not when it only could not be shown', async () => {
    const t = await run({ review: [review()], 'review-2': [review()], proof: [proof('failed', 'backend')], 'proof-2': [proof('not_evidenced')] })
    expect(t.visits).toEqual(['check_ticket#1', 'foreman#1', 'build_backend#1', 'review#1', 'proof#1', 'build_backend#2', 'review#2', 'proof#2', 'finish#1'])
  }, 30_000)

  it('has a review of the work, and asks for a reason to approve what is not proven', async () => {
    const t = await run({ review: [review({ findings: [{ ...FINDING, severity: 'P2' }] })], proof: [proof('not_evidenced')] })
    const sources = sourcesFor(k!.runner.stagesOf(t.task), 'finish#1/ship')!
    expect(reviewOf(t.history, sources)).toMatchObject({
      criteria: [{ id: 'saves', status: 'unproven', shows: 'It did.' }],
      findings: [{ isOpen: true, file: 'README.md', line: 1, severity: 'P2' }],
      reading: { value: reading },
      isReviewOld: false,
    })
    const answer = { approval: 'finish#1/ship', answer: 'approve', by: 'lawrence' } as const
    expect(() => k!.runner.answer(t.id, answer)).toThrow(/without proof for: use \{\{ braces/)
    k!.runner.answer(t.id, { ...answer, note: 'I looked myself.' })
    await k!.runner.idle()
    expect(k!.store.get(t.id)!.state).toBe('done')
  }, 30_000)

  const bug = (reproduced: boolean) => ({ reproduced, summary: 'Export with an empty name.', cause: 'src/export.ts', files: [] })
  const report = { summary: 'It is the cache.', answers: [{ question: 'saves', answer: 'Yes.', certainty: 'seen' }], places: [{ file: 'README.md', line: 1, shows: 'The cache.' }], next: ['Clear the cache'] }

  it('reproduces a bug before it is fixed', async () => {
    const t = await run({ check_ticket: [{ ...TICKET, kind: 'bug' }], reproduce: [bug(true)], review: [review()], proof: [proof('proven')] })
    expect(t.visits).toEqual(['check_ticket#1', 'reproduce#1', 'foreman#1', 'build_backend#1', 'review#1', 'proof#1', 'finish#1'])
    expect(t.promptOf('delivery#1/build_backend#1')).toContain('Export with an empty name.')
  }, 30_000)

  it('reports on a bug that it cannot reproduce, instead of guessing a fix', async () => {
    const t = await run({ check_ticket: [{ ...TICKET, kind: 'bug' }], reproduce: [bug(false)], investigate: [report] })
    expect(t.visits).toEqual(['check_ticket#1', 'reproduce#1', 'investigate#1'])
    expect(t.task).toMatchObject({ state: 'waiting', reason: 'Does this report answer the ticket?' })
  }, 30_000)

  it('ends an investigation with a report and no pull request, once you approve it', async () => {
    const t = await run({ check_ticket: [{ ...TICKET, kind: 'investigation' }], investigate: [report], 'investigate-2': [report] })
    expect(t.visits).toEqual(['check_ticket#1', 'investigate#1'])
    // Nothing of this is pushed, so it doesn't matter what is new there.
    expect(await k!.runner.mainNews(t.task)).toBeUndefined()
    k!.runner.answer(t.id, { approval: 'investigate#1/answered', answer: 'revise', by: 'lawrence', note: 'And on Windows?' })
    await k!.runner.idle()
    // What an agent left in the files changes nothing.
    k!.store.record(t.id, { events: [{ type: 'visit.finished', visit: 'aside#1', output: {}, commit: 'c'.repeat(40) }] })
    k!.runner.answer(t.id, { approval: 'investigate#2/answered', answer: 'approve', by: 'lawrence' })
    await k!.runner.idle()
    expect(k!.store.get(t.id)).toMatchObject({ state: 'done', reason: expect.stringContaining('without a pull request') })
    expect(k!.store.get(t.id)).not.toHaveProperty('pullRequest')
    expect(k!.store.history(t.id).filter(({ type }) => type.startsWith('main.'))).toEqual([])
  }, 30_000)

  it('asks again when a report leaves out a question', async () => {
    const t = await run({ check_ticket: [{ ...TICKET, kind: 'investigation' }], investigate: [{ ...report, answers: [] }], 'investigate-2': [report] })
    expect(t.visits).toEqual(['check_ticket#1', 'investigate#1', 'investigate#2'])
    expect(t.promptOf('investigate#2')).toContain('leaves out')
  }, 30_000)

  it('asks a reviewer again who names a line that is not there', async () => {
    const wrong = review({ findings: [{ ...FINDING, severity: 'P2', line: 900 }] })
    const t = await run({ review: [wrong], 'review-2': [review()], proof: [proof('proven')] })
    expect(t.visits.slice(3, 5)).toEqual(['review#1', 'review#2'])
    expect(t.promptOf('delivery#1/review#2')).toContain('README.md')
  }, 30_000)
})
