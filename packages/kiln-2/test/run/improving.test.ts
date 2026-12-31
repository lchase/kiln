import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer } from '../../src/server.js'
import type { ProblemDetails } from '../../src/problems.js'
import type { AgentVisit } from '../../src/run/runner.js'
import type { VisitResult } from '../../src/run/visit.js'
import { REPO, setup, until } from './setup.js'

const usage = { tokens: 100, usd: 0.5 }
const WHY = 'Nobody told the builder.'
const answer = (more: object = {}): VisitResult => ({ status: 'finished', usage, output: { suggestion: { cause: 'factory', why: WHY, ...more } } })

describe('suggesting a change to the factory', () => {
  let k: ReturnType<typeof setup>
  let seen: { visit: AgentVisit; problem: string }[]
  /** What each agent does in its copy, and what it answers. */
  let agents: ((folder: string) => VisitResult)[]
  let problem: number
  const own = () => readFileSync(path.join(k.factoryDir, 'stages', 'build.md'), 'utf8')
  const build = (folder: string) => path.join(folder, 'stages', 'build.md')
  const adds = (text: string) => (folder: string) => {
    appendFileSync(build(folder), `\n${text}\n`)
    return answer()
  }

  const attach = () =>
    vi.spyOn(k.runner, 'runAgent').mockImplementation(async (visit) => {
      seen.push({ visit, problem: readFileSync(path.join(visit.readDirs![0]!, 'problem.md'), 'utf8') })
      const next = agents.shift()
      if (!next) throw new Error('nothing to do')
      return next(visit.worktree)
    })
  beforeEach(() => {
    k = setup()
    seen = []
    agents = []
    attach()
    problem = k.store.addProblem({ name: 'Empty lists are not tested', description: 'Tests miss them.' })
    for (let n = 1; n <= 4; n++) {
      const id = k.add(`Add the big export ${n}`)
      k.store.record(id, { state: 'running', factoryVersion: 'v1', events: [{ type: 'visit.refused', visit: 'build#1', reason: `No test for the empty case ${n}`, output: {} }] })
      k.store.record(id, { state: 'cancelled' })
    }
    k.store.placeFindings(problem, k.store.setbacks().map(({ task, id }) => `${task}/${id}`))
  })
  afterEach(async () => {
    k.runner.close()
    await k.runner.idle()
    k.store.close()
  })
  const suggest = async (...next: typeof agents) => {
    agents.push(...next)
    k.runner.improving.start(problem, 'me')
    await k.runner.improving.idle()
    return (await k.runner.improving.of(problem))!
  }

  it('writes it in a copy, from some of the tasks', async () => {
    const before = own()
    const { improvement, change, isOutdated } = await suggest(adds('Test the empty case too.'))
    expect(improvement).toMatchObject({ state: 'ready', why: WHY, by: 'me', usage, seen: [4, 2, 1], kept: [3], tries: 1 })
    expect(change).toMatchObject({ files: [{ name: 'stages/build.md', added: 2, removed: 0 }], texts: { 'stages/build.md': expect.stringContaining('Test the empty case too.') } })
    expect(change!.changes.map(({ text }) => text).join()).toContain('other instructions')
    expect(isOutdated).toBeUndefined()
    expect((await k.runner.improving.diffOf(improvement.id, 'stages/build.md'))!.text).toContain('+Test the empty case too.')
    // Your folder is as it was, and so is what new tasks run on.
    expect(own()).toBe(before)
    expect(k.runner.factoryFor(REPO).version).toBe(improvement.base)
    expect(k.runner.versions().map(({ version }) => version)).not.toContain(improvement.version)
    expect(seen[0]!.visit).toMatchObject({ mayAsk: false, repository: { allow: [] } })
    expect(seen[0]!.visit.onlyReads).toBeUndefined()
    expect(seen[0]!.problem).toContain('empty case 4')
    // It never hears of the one that the test is for.
    expect(seen[0]!.problem).not.toContain('empty case 3')
    expect(readdirSync(path.join(k.home, 'improvements', 'work'))).toEqual([])
    writeFileSync(path.join(k.factoryDir, 'stages', 'build.md'), `${before}\nMine.\n`)
    k.runner.factory()
    expect((await k.runner.improving.of(problem))!.isOutdated).toBe(true)
  })

  it('takes nothing that a suggestion may not touch, and tells the next agent', async () => {
    const { improvement } = await suggest(
      (folder) => {
        const file = path.join(folder, 'factory.yaml')
        writeFileSync(file, readFileSync(file, 'utf8').replace(/ {6}gates:\n(?: {8}.*\n)+/, ''))
        return adds('Test the empty case too.')(folder)
      },
      adds('As in add the big export 2, test the empty case.'),
      adds('Test the empty case too.'),
    )
    expect(improvement).toMatchObject({ state: 'ready', tries: 3, usage: { tokens: 300, usd: 1.5 } })
    expect(improvement.refused).toBeUndefined()
    expect(seen[1]!.visit.prompt).toMatch(/not kept[\s\S]*approval/)
    expect(seen[2]!.visit.prompt).toContain('may not name: Add the big export 2')
  })

  it('gives up after three tries, and says why', async () => {
    const nothing = () => answer()
    const broken = (folder: string) => {
      writeFileSync(path.join(folder, 'factory.yaml'), 'name: [')
      return answer()
    }
    const { improvement, change } = await suggest(nothing, nothing, broken)
    expect(improvement).toMatchObject({ state: 'failed', refused: expect.stringContaining('has mistakes') })
    expect(change).toBeUndefined()
    expect(seen[1]!.visit.prompt).toContain('It changes nothing.')
    // You can ask again.
    expect((await suggest(adds('Test the empty case too.'))).improvement.state).toBe('ready')
  })

  it('says when the cause is in the repository, or it found none', async () => {
    const { improvement } = await suggest(() => answer({ cause: 'repository', title: 'Fix it' }), () => answer({ cause: 'repository', repository: REPO, title: 'Fix the flaky test', text: 'It fails at night.' }))
    expect(seen[1]!.visit.prompt).toContain('name it in `repository`')
    expect(improvement).toMatchObject({ state: 'repository', ticket: { repo: REPO, title: 'Fix the flaky test' } })
    expect((await suggest(() => answer({ cause: 'unclear' }))).improvement).toMatchObject({ state: 'unclear', why: WHY })
  })

  it('lets you edit it, by the same rules', async () => {
    const { improvement: { id, version } } = await suggest(adds('Test the empty case too.'))
    const edit = (file: string, text: string) => () => k.runner.improving.edit(id, file, text, 'me')
    expect(edit('stages/build.md', own())).toThrow('changes nothing')
    expect(edit('stages/plan.md', 'Mine')).toThrow("doesn't change")
    expect(edit('../../x', 'Mine')).toThrow("doesn't change")
    expect(edit('stages/build.md', `${own()}\nLike Add the big export 3.\n`)).toThrow('may not name')
    edit('stages/build.md', `${own()}\nTest what is empty.\n`)()
    const { improvement, change } = (await k.runner.improving.of(problem))!
    expect(improvement).toMatchObject({ edited: { by: 'me' }, state: 'ready' })
    expect(improvement.version).not.toBe(version)
    expect(change!.texts['stages/build.md']).toContain('Test what is empty.')
    expect(existsSync(path.join(k.home, 'improvements', 'edits', String(id)))).toBe(false)
  })

  it('says when it changes the stage that finds the problem', async () => {
    k.store.setbacks = () => [1, 2, 3].map((task) => ({ id: '1-stage', task, kind: 'stage', at: new Date().toISOString(), stage: 'build', reason: 'x', troubles: [], title: 'x', repo: REPO, source: 'manual' }))
    k.store.placeFindings(problem, [1, 2, 3].map((task) => `${task}/1-stage`))
    expect((await suggest(adds('Look less.'))).change!.changesFinder).toEqual(['build'])
  })

  it('needs a real problem', () => {
    const start = () => k.runner.improving.start(problem, 'me')
    k.runner.grouping.setNone(problem, true, 'me')
    expect(start).toThrow('no problem')
    k.runner.grouping.setNone(problem, false, 'me')
    k.runner.grouping.move(problem, k.runner.grouping.details(problem)!.findings.slice(0, 2).map(({ key }) => key), 'Another', 'me')
    expect(start).toThrow('fewer than 3')
    problem = 99
    expect(start).toThrow('no such problem')
  })

  it('goes on after a restart with the same agent', async () => {
    agents.push(adds('Lost.'))
    k.runner.improving.start(problem, 'me')
    k.runner.close()
    await k.runner.improving.idle()
    expect(k.store.improvements()).toMatchObject([{ state: 'writing', tries: 1 }])
    k.runner = k.newRunner()
    attach()
    agents.push(() => answer())
    k.runner.improving.wake()
    await k.runner.improving.idle()
    expect(seen[1]!.visit.runId).toBe(seen[0]!.visit.runId)
    // What it wrote before the break is still there.
    expect((await k.runner.improving.of(problem))!.change!.texts['stages/build.md']).toContain('Lost.')
  })

  it('does all of it over the API', async () => {
    const server = await startServer({ port: 0, uiDir: '', api: { store: k.store, runner: k.runner, user: 'me' } })
    const ask = async (target: string, body?: unknown) => {
      const res = await fetch(`${server.url}/api/${target}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: (await res.json()) as ProblemDetails & { text?: string; improvement: { ticket?: { task?: number } } } }
    }
    const done = () => until(() => k.store.improvements().every(({ state }) => state !== 'writing'))
    try {
      agents.push(adds('Test the empty case too.'), () => answer({ cause: 'repository', repository: REPO, title: 'Fix it', text: 'Now.' }))
      expect((await ask(`problems/${problem}/suggest`, {})).status).toBe(200)
      await done()
      expect((await ask(`problems/${problem}`)).body.improvement).toMatchObject({ improvement: { state: 'ready' }, change: { files: [{ name: 'stages/build.md' }] } })
      expect((await ask('improvements/1/diff?file=stages/build.md')).body.text).toContain('+Test the empty case')
      expect((await ask('improvements/1/diff?file=x')).status).toBe(404)
      expect((await ask('improvements/1/edit', { file: 'stages/build.md', text: `${own()}\nMine.\n` })).status).toBe(200)
      expect((await ask('improvements/1/edit', { file: 'stages/build.md', text: own() })).status).toBe(409)
      expect((await ask('improvements/1/task', { title: 'x', text: '' })).status).toBe(409)
      expect((await ask('improvements/9/edit', {})).status).toBe(404)
      await ask(`problems/${problem}/suggest`, {})
      await done()
      const made = await ask('improvements/2/task', { title: 'Fix it now', text: 'Now.' })
      const { task } = made.body.improvement.ticket!
      expect(k.store.get(task!)).toMatchObject({ title: 'Fix it now', repo: REPO, source: 'manual' })
      expect((await ask('improvements/2/task', { title: 'Fix it now', text: 'Now.' })).status).toBe(409)
    } finally {
      await server.close()
    }
  })
})
