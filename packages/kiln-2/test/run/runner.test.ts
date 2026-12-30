import { addIssueFile } from '../../src/sources/markdown.js'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isAlive } from '../../src/run/process-tree.js'
import { Repositories } from '../../src/run/repos.js'
import { describePullRequest } from '../../src/run/description.js'
import { copyExample, EXAMPLES } from '../factory/helpers.js'
import { FAKE_YAK, REPO, setup, until } from './setup.js'

const PLAN = { steps: ['Do it'] }
const kilns: ReturnType<typeof setup>[] = []
const kiln = (...args: Parameters<typeof setup>) => {
  const made = setup(...args)
  kilns.push(made)
  return made
}
afterEach(async () => {
  for (const { runner, store } of kilns.splice(0)) {
    runner.close()
    for (const { id } of store.list()) await runner.cancel(id)
    store.close()
  }
})

describe('TaskRunner with the mock agent', () => {
  it('takes a task from queued to running to its approval', async () => {
    const k = kiln({ plan: [PLAN] })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()

    const task = k.store.get(id)
    expect(task).toMatchObject({ state: 'waiting', reason: 'Is this plan right?', branch: `kiln2/${id}` })
    expect(task?.factoryVersion).toBe(k.runner.factoryFor(task!.repo).version)
    expect(task?.baseCommit).toBe(k.git('rev-parse', 'HEAD'))
    const version = expect.stringMatching(/^\d+\.\d+\.\d+/)
    expect(k.store.history(id).find((e) => e.type === 'visit.started')).toMatchObject({ versions: { kiln: version, yak: version } })
    const history = k.store.history(id)
    expect(history.map((entry) => (entry.type === 'state' ? entry.to : entry.type))).toEqual([
      'added', 'running', 'visit.started', 'visit.finished', 'approval.opened', 'waiting',
    ])
    expect(history[3]).toMatchObject({ visit: 'plan#1', output: { plan: PLAN }, usage: { tokens: 15 } })
  })

  it('runs every stage in one worktree and keeps its own files out of it', async () => {
    const k = kiln({ plan: [PLAN], build: ['Built it.'] })
    k.withoutApproval()
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()

    expect(k.store.get(id)).toMatchObject({ state: 'done' })
    expect(k.store.history(id).findLast((e) => e.type === 'visit.finished')).toMatchObject({ output: { text: 'Built it.' } })
    expect(readdirSync(k.worktree(id)).sort()).toEqual(['.git', 'README.md', 'test'])
    expect(k.git('branch', '--list')).toBe('* trunk')

    // The agent sees the task as it was written, and what the plan stage produced.
    const visits = path.join(k.home, 'tasks', String(id), 'visits')
    const prompts = readdirSync(visits).map((file) => JSON.parse(readFileSync(path.join(visits, file), 'utf8')))
    const build = JSON.stringify(prompts.find(({ name }) => name === 'build'))
    expect(build).toContain('Do it')
  })

  it('sends a wrong output back to the agent, then goes on', async () => {
    const k = kiln({ plan: [{ steps: 'none' }, PLAN] })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('waiting')
    expect(k.store.history(id).find((e) => e.type === 'visit.finished')).toMatchObject({ usage: { tokens: 30 } })
  })

  it('fails the task with the stage and the reason when the output stays wrong', async () => {
    const k = kiln({ plan: [{ steps: 'none' }] })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    const reason = expect.stringMatching(/^plan: its output doesn't match schemas\/plan\.json\. .*steps.*must be array/)
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason })
    expect(k.store.history(id)).toContainEqual(expect.objectContaining({ type: 'visit.failed', visit: 'plan#1', reason }))
  })

  it('finishes on the factory version it started with', async () => {
    const k = kiln({ plan: [PLAN] })
    const id = k.add()
    k.runner.wake()
    await until(() => k.store.get(id)?.factoryVersion !== undefined)
    writeFileSync(path.join(k.factoryDir, 'factory.yaml'), 'broken')
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('waiting')
  })
})

describe('TaskRunner approvals', () => {
  const APPROVE = { approval: 'plan#1/plan_ok', answer: 'approve', by: 'lawrence' } as const
  const waiting = async (options: Parameters<typeof setup>[1] = {}) => {
    const k = kiln({ plan: [PLAN], build: ['Built it.'] }, options)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    return { k, id }
  }
  const visits = (k: ReturnType<typeof setup>, id: number) =>
    k.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [e.visit] : []))

  it('saves the question and what it is about, and leaves nothing running', async () => {
    const { k, id } = await waiting()
    expect(k.store.history(id)).toContainEqual(
      expect.objectContaining({ type: 'approval.opened', visit: 'plan#1/plan_ok', about: 'plan#1', question: 'Is this plan right?' }),
    )
    const runs = path.join(k.home, 'tasks', String(id), 'runs')
    const [started] = readFileSync(path.join(runs, readdirSync(runs)[0]!, 'journal.jsonl'), 'utf8').split('\n')
    expect(await isAlive(JSON.parse(started!).pid)).toBe(false)
  })

  it('starts the next stage within two seconds of a yes, and passes the note on', async () => {
    const { k, id } = await waiting()
    const asked = Date.now()
    k.runner.answer(id, { ...APPROVE, note: 'Keep it short.' })
    await until(() => visits(k, id).includes('build#1'))
    expect(Date.now() - asked).toBeLessThan(2000)
    await k.runner.idle()

    expect(k.store.get(id)?.state).toBe('done')
    expect(k.store.history(id)).toContainEqual(
      expect.objectContaining({ type: 'approval.answered', visit: 'plan#1/plan_ok', answer: 'approve', by: 'lawrence', note: 'Keep it short.' }),
    )
    const folder = path.join(k.home, 'tasks', String(id), 'visits')
    const build = readdirSync(folder).map((file) => readFileSync(path.join(folder, file), 'utf8')).find((text) => text.includes('"name":"build"'))
    expect(build).toContain('Keep it short.')
  })

  it('takes only the first answer', async () => {
    const { k, id } = await waiting()
    k.runner.answer(id, APPROVE)
    expect(() => k.runner.answer(id, APPROVE)).toThrow('lawrence already approved this')
    expect(() => k.runner.answer(id, { ...APPROVE, answer: 'reject', note: 'no' })).toThrow('lawrence already approved this')
    await k.runner.idle()
    expect(() => k.runner.answer(id, APPROVE)).toThrow('lawrence already approved this')
    expect(visits(k, id)).toEqual(['plan#1', 'build#1'])
  })

  it('ends the task on a no and keeps the reason', async () => {
    const { k, id } = await waiting()
    k.runner.answer(id, { ...APPROVE, answer: 'reject', note: 'Wrong screen.' })
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'rejected', reason: 'Wrong screen.' })
    expect(visits(k, id)).toEqual(['plan#1'])
  })

  it('refuses an answer to an approval that is not open', async () => {
    const { k, id } = await waiting()
    expect(() => k.runner.answer(id, { ...APPROVE, approval: 'build#1/ok' })).toThrow(`task ${id} has no approval "build#1/ok"`)
    await k.runner.cancel(id)
    expect(() => k.runner.answer(id, APPROVE)).toThrow(`task ${id} is cancelled, so it has no open approval`)
  })

  it('goes on after a restart when the answer was saved just before Kiln stopped', async () => {
    const { k, id } = await waiting()
    k.runner.close()
    k.runner.answer(id, APPROVE)
    expect(visits(k, id)).toEqual(['plan#1'])

    const next = k.newRunner()
    next.wake()
    await next.idle()
    expect(k.store.get(id)?.state).toBe('done')
    expect(visits(k, id)).toEqual(['plan#1', 'build#1'])
  })

  it('keeps to the limit, and puts an approved task before new ones', async () => {
    const { k, id } = await waiting({ tasksAtOnce: 1 })
    const [second, third] = [k.add(), k.add()]
    k.runner.wake()
    k.runner.answer(id, APPROVE)
    expect(k.store.list().map(({ state }) => state)).toEqual(['queued', 'running', 'queued'])
    await until(() => k.store.get(id)?.state === 'done')
    expect(k.store.history(third).find((e) => e.type === 'state')?.position).toBeGreaterThan(k.store.get(id)!.position)
    await k.runner.idle()
    expect(k.store.get(second)?.state).toBe('waiting')
  })
})

describe('TaskRunner with loops', () => {
  const tests = (failed: number) => ({ failed, output: failed ? 'export.test.ts: expected a file' : 'ok' })
  const REVIEW = { verdict: 'pass', findings: [] }
  const answers = {
    check_ticket: [{ criteria: [{ id: 'saves', text: 'use {{ braces }}', test: 'The export page' }], missing: [] }], build: [{ change: { summary: 'Built it.', files: [] }, reading: { understood: 'Exports fail.', gaps: [] } }], test: [tests(1)], 'test-2': [tests(0)],
    correctness: [REVIEW], security: [REVIEW], foreman: [{ to: 'none', reason: 'The export page changed.' }] as unknown[], proof: [{ entries: [{ criterion: 'saves', shows: 'It did.', files: [] }] }], finish: ['Export works.'],
  }
  const promptOf = (k: ReturnType<typeof setup>, id: number, visit: string) => {
    const started = k.store.history(id).find((e) => e.type === 'visit.started' && e.visit === visit)
    if (started?.type !== 'visit.started') throw new Error(`no visit ${visit}`)
    return readFileSync(path.join(k.home, 'tasks', String(id), 'visits', `${started.runId}.json`), 'utf8')
  }
  const visits = (k: ReturnType<typeof setup>, id: number) => k.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [e.visit] : []))

  it('runs the delivery example: failed tests go back to Build, and so do you', async () => {
    const k = kiln(answers, {}, copyExample('delivery').root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'waiting', reason: 'Is this ready to become a pull request?' })
    expect(visits(k, id)).toEqual([
      'check_ticket#1', 'delivery#1/build#1', 'delivery#1/test#1', 'delivery#1/build#2', 'delivery#1/test#2',
      'delivery#1/reviews#1/correctness#1', 'delivery#1/reviews#1/security#1', 'delivery#1/foreman#1', 'delivery#1/proof#1', 'finish#1',
    ])
    expect(promptOf(k, id, 'delivery#1/build#2')).toContain('Any test fails.')
    expect(promptOf(k, id, 'delivery#1/build#2')).toContain('export.test.ts: expected a file')

    k.runner.answer(id, { approval: 'finish#1/work_ok', answer: 'revise', by: 'lawrence', note: 'Use the old file name.' })
    await until(() => visits(k, id).includes('delivery#2/build#1'))
    expect(promptOf(k, id, 'delivery#2/build#1')).toContain('Use the old file name.')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('lets the lead choose a route that no rule decides, and keeps the choice out of the pull request', async () => {
    const k = kiln({ ...answers, foreman: [{ to: 'end', reason: 'Only the names inside changed.' }] }, {}, copyExample('delivery').root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'waiting', reason: 'Is this ready to become a pull request?' })
    expect(visits(k, id).slice(-2)).toEqual(['delivery#1/foreman#1', 'finish#1'])
    expect(k.store.history(id)).toContainEqual(expect.objectContaining({ type: 'visit.finished', visit: 'delivery#1/foreman#1', output: { next_stage: { to: 'end', reason: 'Only the names inside changed.' } } }))
    const prompt = promptOf(k, id, 'delivery#1/foreman#1')
    expect(prompt).toContain('Nothing changes for users, so there is nothing to show.')
    expect(prompt).not.toContain('The correctness review asks for changes.')
    expect(prompt).toContain('Only your answer counts.')
    const { workflow } = copyExample('delivery').load()
    expect(describePullRequest(k.store.get(id)!, workflow!, k.store.history(id)).body).not.toContain('Only the names inside changed.')
  })

  it('takes no route that the factory does not list', async () => {
    const k = kiln({ ...answers, foreman: [{ to: 'build', reason: 'I would like more tests.' }] }, {}, copyExample('delivery').root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('failed')
    expect(visits(k, id).at(-1)).toBe('delivery#1/foreman#1')
  })

  it('stops as stuck at the limit, and stays so after a restart', async () => {
    const failing = (output: string) => [{ failed: 2, output }]
    const k = kiln({ ...answers, 'test-2': failing('b'), 'test-3': failing('c'), 'test-4': failing('d') }, {}, copyExample('delivery').root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    const reason = expect.stringContaining('"test" already sent the work to "build" 3 times')
    expect(k.store.get(id)).toMatchObject({ state: 'stuck', reason })
    expect(visits(k, id).at(-1)).toBe('delivery#1/test#4')
    const next = k.newRunner()
    next.wake()
    await next.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'stuck' })
    expect(await next.cancel(id)).toBe(true)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('stops earlier when the same failure comes back, until you allow another round', async () => {
    const k = kiln({ ...answers, 'test-2': [tests(2)] }, {}, copyExample('delivery').root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    const task = k.store.get(id)!
    expect(task).toMatchObject({ state: 'stuck', reason: expect.stringContaining('exactly the same problem again') })
    expect(visits(k, id).at(-1)).toBe('delivery#1/test#3')
    k.runner.retry(id, { position: task.position, by: 'lawrence', rounds: 1, note: 'Look at the time zone.' })
    await k.runner.idle()
    expect(visits(k, id).at(-1)).toBe('delivery#1/test#4')
    expect(promptOf(k, id, 'delivery#1/build#4')).toContain('Look at the time zone.')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
})

describe('TaskRunner with several outputs and files', () => {
  const twoOutputs = () => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', 'start: { to: check_ticket }', 'start: { to: delivery }')
    return factory.root
  }
  const CHANGE = { summary: 'Built it.', files: [] }
  const GAP = { gap: 'No file name is given.', choice: 'export.csv' }

  it('saves each output by its name, for rules and later stages', async () => {
    const k = kiln({ build: [{ change: CHANGE, reading: { understood: 'Exports fail.', gaps: [GAP] } }] }, {}, twoOutputs())
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.history(id).find((e) => e.type === 'visit.finished')).toMatchObject({ output: { change: CHANGE, reading: { gaps: [GAP] } } })
  })

  it('names the output that is wrong', async () => {
    const k = kiln({ build: [{ change: CHANGE, reading: { understood: 'Exports fail.', gaps: 'none' } }] }, {}, twoOutputs())
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/^build: its output doesn't match schemas\/reading\.json\. reading.*must be array/) })
  })

  it('keeps files outside the worktree and out of the change, and records what ran', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('start: { to: plan }', 'start: { to: build }'))
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(path.join(k.worktree(id), 'child.pid')))
    mkdirSync(path.join(k.worktree(id), '.kiln-files'))
    mkdirSync(path.join(k.worktree(id), 'sub', '.kiln-files'), { recursive: true })
    writeFileSync(path.join(k.worktree(id), 'sub', '.kiln-files', 'copy.txt'), 'x')
    writeFileSync(path.join(k.worktree(id), '.kiln-files', 'log.txt'), 'token: ghp_abcdefghijklmnopqrstuvwxyz')
    const runs = path.join(k.home, 'tasks', String(id), 'runs')
    const sessions = path.join(runs, readdirSync(runs)[0]!, 'sessions')
    mkdirSync(sessions)
    writeFileSync(path.join(sessions, 'work.jsonl'), '{"type":"system","subtype":"init","model":"claude-opus","claude_code_version":"2.1.0"}\n{"type":"assistant","message":{"content":[{"type":"text","text":"Uses ghp_abcdefghijklmnopqrstuvwxyz"}]}}\n')
    expect(k.runner.activityOf(k.store.get(id)!, 'build#1')).toMatchObject({ phase: 'working', lines: [{ text: 'Uses [redacted]', isSaid: true }] })
    expect(k.runner.activityOf(k.store.get(id)!, 'build#2')).toBeUndefined()
    writeFileSync(path.join(k.worktree(id), 'release'), '')
    await k.runner.idle()

    expect(k.store.history(id).find((e) => e.type === 'visit.finished')).toMatchObject({ files: [{ name: 'log.txt' }], agent: { models: ['claude-opus'], claudeCode: '2.1.0' } })
    expect(readdirSync(k.worktree(id))).not.toContain('.kiln-files')
    expect(execFileSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: k.worktree(id), encoding: 'utf8' })).not.toMatch(/log\.txt|copy\.txt/)
    const task = k.store.get(id)!
    expect(k.runner.readFile(task, 'build#1', 'log.txt')?.content.toString()).toBe('token: [redacted]')
    for (const name of ['../log.txt', 'other.txt']) expect(k.runner.readFile(task, 'build#1', name)).toBeUndefined()
  })
})

describe('TaskRunner with claims to check', () => {
  const reading = { understood: 'Exports fail.', gaps: [] }
  const saying = (...files: string[]) => ({ change: { summary: 'Built it.', files }, reading })
  const start = async (answers: Record<string, unknown[]>) => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', 'start: { to: check_ticket }', 'start: { to: delivery }')
    const k = kiln(answers, {}, factory.root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    return { k, id, build: k.store.history(id).filter((e) => 'visit' in e && e.visit?.includes('build')) }
  }

  it('sends a false claim back to the same stage with the reason, then goes on', async () => {
    const { k, id, build } = await start({ build: [saying('export.ts')], 'build-2': [saying()] })
    expect(build.map((e) => e.type)).toEqual(['visit.started', 'visit.refused', 'visit.started', 'visit.finished'])
    expect(build[1]).toMatchObject({ reason: `change.files has "export.ts", but this stage didn't change that file.`, output: saying('export.ts'), usage: { tokens: 15 } })
    const again = build[2]?.type === 'visit.started' ? build[2].runId : ''
    const prompt = readFileSync(path.join(k.home, 'tasks', String(id), 'visits', `${again}.json`), 'utf8')
    for (const part of ["Your answer wasn't true", "didn't change that file", 'What Kiln checks']) expect(prompt).toContain(part)
  })

  it('fails after two corrections, and a retry gets two more', async () => {
    const { k, id, build } = await start({ build: [saying('export.ts')] })
    expect(build.filter((e) => e.type === 'visit.refused')).toHaveLength(2)
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/^build: its answer still isn't true\. .*"export\.ts"/) })
    k.runner.retry(id, { position: k.store.get(id)!.position, by: 'lawrence' })
    await k.runner.idle()
    expect(k.store.history(id).filter((e) => e.type === 'visit.refused')).toHaveLength(4)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
})

describe('TaskRunner with a ticket that is not ready', () => {
  const ticket = (missing: string[], ...criteria: string[]) => ({ criteria: criteria.map((text) => ({ id: text, text, test: '' })), missing })
  const start = async (answers: Record<string, unknown[]>) => {
    const k = kiln(answers, {}, copyExample('delivery').root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    return { k, id }
  }
  const visits = (k: ReturnType<typeof setup>, id: number) => k.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [e.visit] : []))
  const promptOfLast = (k: ReturnType<typeof setup>, id: number) => {
    const last = k.store.history(id).findLast((e) => e.type === 'visit.started')
    return readFileSync(path.join(k.home, 'tasks', String(id), 'visits', `${last?.type === 'visit.started' && last.runId}.json`), 'utf8')
  }

  it('waits with what is missing, and checks again once the ticket was changed', async () => {
    const { k, id } = await start({ check_ticket: [ticket(['Say which format to use.', 'Say where.'])], 'check_ticket-2': [ticket([], 'Save a CSV')] })
    expect(k.store.get(id)).toMatchObject({ state: 'waiting', reason: "The ticket isn't ready: Say which format to use. (and 1 more)" })
    expect(k.store.history(id)).toContainEqual(expect.objectContaining({ type: 'ticket.unready', visit: 'check_ticket#1', missing: ['Say which format to use.', 'Say where.'] }))
    expect(k.runner.waitingForTicket('manual')).toMatchObject([{ id }])
    expect(k.runner.waitingForTicket('github')).toEqual([])

    const same = { title: 'Fix export', text: 'Use {{ braces }}.' }
    expect(k.runner.changeTicket(id, same)).toBe(false)
    expect(k.runner.changeTicket(id, { ...same, text: 'Save a CSV.' })).toBe(true)
    await until(() => visits(k, id).includes('check_ticket#2'))
    expect(promptOfLast(k, id)).toContain('The ticket was changed')
    expect(promptOfLast(k, id)).toContain('Save a CSV.')
    // It is ready now, so the build starts, and nothing can change the ticket any more.
    await until(() => visits(k, id).includes('delivery#1/build#1'))
    expect(k.runner.changeTicket(id, same)).toBe(false)
  })

  it('checks a markdown file again when it was changed and added again', async () => {
    const k = kiln({ check_ticket: [ticket(['Say where.'])] }, {}, copyExample('delivery').root)
    const add = (text: string) => addIssueFile(REPO, { name: '01-export.md', text }, k)
    const { task, result } = add('# Export')
    expect(result).toBe('added')
    await k.runner.idle()
    expect(add('# Export').result).toBe('already added')
    expect(add('# Export\nOn the export page.')).toMatchObject({ result: 'checked again', task: { id: task.id } })
    await k.runner.idle()
    expect(visits(k, task.id)).toContain('check_ticket#2')
    expect(k.store.list()).toHaveLength(1)
  })

  it('goes on as it is when you say so, once, also after a restart', async () => {
    const { k, id } = await start({ check_ticket: [ticket([])] })
    expect(k.store.get(id)).toMatchObject({ reason: "The ticket isn't ready: It has no acceptance criteria." })
    const next = k.newRunner()
    next.wake()
    await next.idle()
    expect(k.store.get(id)?.state).toBe('waiting')
    const accepted = { visit: 'check_ticket#1', by: 'lawrence', note: 'A CSV will do.' }
    expect(() => next.acceptTicket(id, { ...accepted, visit: 'check_ticket#2' })).toThrow('any more')
    next.acceptTicket(id, accepted)
    expect(() => next.acceptTicket(id, accepted)).toThrow('any more')
    await until(() => visits(k, id).includes('delivery#1/build#1'))
    expect(promptOfLast(k, id)).toContain('A CSV will do.')
    await next.idle()
  })

  it('sends made-up criteria back', async () => {
    const { k, id } = await start({ check_ticket: [ticket([], 'It is fast')] })
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringContaining("isn't in the ticket") })
  })
})

describe('TaskRunner with a question from an agent', () => {
  const ASK = { question: { text: 'CSV or JSON?', options: ['CSV', 'JSON'] } }
  const REPLY = { question: 'plan#1', answer: 'CSV', by: 'lawrence' }
  const visits = (k: ReturnType<typeof setup>, id: number) => k.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [e.visit] : []))

  it('waits with nothing running, also after a restart, then goes on with the first answer', async () => {
    const k = kiln({ plan: [ASK], 'plan-2': [PLAN] })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'waiting', reason: 'CSV or JSON?' })
    expect(k.store.history(id)).toContainEqual(expect.objectContaining({ type: 'question.asked', visit: 'plan#1', options: ['CSV', 'JSON'], usage: { tokens: 15 } }))

    k.runner.close()
    const next = k.newRunner()
    next.wake()
    await next.idle()
    expect(visits(k, id)).toEqual(['plan#1'])
    expect(() => next.reply(id, { ...REPLY, question: 'build#1' })).toThrow('no open question')
    next.reply(id, REPLY)
    expect(() => next.reply(id, { ...REPLY, answer: 'JSON' })).toThrow('lawrence already answered this: CSV')
    await next.idle()

    expect(visits(k, id)).toEqual(['plan#1', 'plan#2'])
    expect(k.store.get(id)).toMatchObject({ state: 'waiting', reason: 'Is this plan right?' })
    const run = k.store.history(id).find((e) => e.type === 'visit.started' && e.visit === 'plan#2')
    expect(readFileSync(path.join(k.home, 'tasks', String(id), 'visits', `${run?.type === 'visit.started' && run.runId}.json`), 'utf8')).toContain('The answer: CSV')
  })

  it('takes no more questions than the stage may ask', async () => {
    const k = kiln({ plan: [ASK] })
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('        artifacts:\n', '        maxQuestions: 1\n        artifacts:\n'))
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    k.runner.reply(id, REPLY)
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/^plan: its output doesn't match/) })
  })

  it('can be ended instead of answered', async () => {
    const k = kiln({ plan: [ASK] })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(await k.runner.cancel(id)).toBe(true)
    expect(() => k.runner.reply(id, REPLY)).toThrow('no open question')
  })
})

describe('TaskRunner with help from you', () => {
  const visits = (k: ReturnType<typeof setup>, id: number) => k.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [e.visit] : []))
  const helpOf = (k: ReturnType<typeof setup>, id: number) => k.runner.helpFor(k.store.get(id)!)
  const position = (k: ReturnType<typeof setup>, id: number) => k.store.get(id)!.position
  const WRONG = { steps: 'none' }

  it('repeats the stage that failed, gives its agent your note, and takes only the first retry', async () => {
    const k = kiln({ plan: [WRONG], 'plan-2': [PLAN], build: ['Built it.'] })
    k.withoutApproval()
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('failed')
    expect(helpOf(k, id)).toEqual({ visit: 'plan#1', canRetry: true, hasNextAgent: true, canAddRounds: false })

    const seen = position(k, id)
    expect(() => k.runner.retry(id, { position: seen, by: 'lawrence', rounds: 1 })).toThrow(/isn't stuck at a limit/)
    expect(() => k.runner.retry(id, { position: seen - 1, by: 'lawrence' })).toThrow(/has changed since/)
    k.runner.retry(id, { position: seen, by: 'lawrence', note: 'Steps is a list.' })
    expect(() => k.runner.retry(id, { position: seen, by: 'lawrence' })).toThrow(/needs no help/)
    await k.runner.idle()

    expect(k.store.get(id)?.state).toBe('done')
    expect(visits(k, id)).toEqual(['plan#1', 'plan#2', 'build#1'])
    const run = k.store.history(id).find((e) => e.type === 'visit.started' && e.visit === 'plan#2')
    const file = path.join(k.home, 'tasks', String(id), 'visits', `${run?.type === 'visit.started' && run.runId}.json`)
    expect(readFileSync(file, 'utf8')).toContain('Steps is a list.')
  })

  it('adds rounds to a limit and stops at the new one', async () => {
    const factory = copyExample('simple')
    factory.write('schemas/tests.json', readFileSync(path.join(EXAMPLES, 'delivery', 'schemas', 'tests.json'), 'utf8'))
    factory.write('factory.yaml', LOOP_FACTORY)
    const k = kiln({ build: ['Built it.'], test: [{ failed: 1, output: '' }] }, {}, factory.root)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'stuck' })
    expect(helpOf(k, id)).toEqual({ visit: 'test#2', canRetry: true, hasNextAgent: true, canAddRounds: true })

    k.runner.retry(id, { position: position(k, id), by: 'lawrence', rounds: 1 })
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'stuck', reason: expect.stringContaining('2 times') })
    expect(visits(k, id)).toEqual(['build#1', 'test#1', 'build#2', 'test#2', 'build#3', 'test#3'])
    expect(await k.runner.cancel(id)).toBe(true)
    expect(k.store.get(id)?.state).toBe('cancelled')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('tries again when the task failed before any stage', async () => {
    const k = kiln({ plan: [PLAN] })
    const id = k.add()
    const away = `${k.repo}-away`
    renameSync(k.repo, away)
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('failed')
    expect(helpOf(k, id)).toEqual({ visit: undefined, canRetry: true, hasNextAgent: true, canAddRounds: false })

    renameSync(away, k.repo)
    k.runner.retry(id, { position: position(k, id), by: 'lawrence' })
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('waiting')
  })

  it('goes on with a task whose run was cut off by a restart, also when its record is unreadable', async () => {
    const k = kiln({ plan: [PLAN], build: ['Built it.'] })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    k.runner.answer(id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'lawrence' })
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('done')

    // As the computer leaves it when it stops in the first moment of a run.
    const cut = k.add()
    k.runner.close()
    const factoryVersion = k.store.get(id)!.factoryVersion!
    const next = k.newRunner()
    const { path: worktree, base, branch } = await new Repositories(path.join(k.home, 'repos'), { 'your-name/your-repo': k.repo })
      .createWorktree('your-name/your-repo', cut, k.worktree(cut))
    k.store.record(cut, { state: 'running', factoryVersion, branch, baseCommit: base, events: [{ type: 'visit.started', visit: 'plan#1', runId: 'cut-off' }] })
    const run = path.join(path.dirname(worktree), 'runs', 'cut-off')
    mkdirSync(run, { recursive: true })
    writeFileSync(path.join(run, 'journal.jsonl'), '{"t":"run.st')
    next.wake()
    await next.idle()
    expect(k.store.get(cut)).toMatchObject({ state: 'failed', reason: 'run cut-off was cut off before it did anything' })

    next.retry(cut, { position: position(k, cut), by: 'lawrence' })
    // Saved before anything starts, so a stop right here loses nothing.
    next.close()
    const later = k.newRunner()
    later.wake()
    await later.idle()
    expect(k.store.get(cut)?.state).toBe('waiting')
    expect(visits(k, cut)).toEqual(['plan#1', 'plan#2'])
    later.close()
  })
})

const LOOP_FACTORY = `
schemaVersion: "0.2.0"
name: Loop
workerDefaults: { model: sonnet }
repositories:
  - { owner: your-name, name: your-repo }
blueprint:
  worker: lead
  start: { to: build }
  stages:
    build: { worker: builder, prompt: Build it., to: test }
    test:
      worker: builder
      prompt: Test it.
      x-kiln: { artifacts: { tests: { schema: schemas/tests.json } } }
      to:
        - { stage: build, when: Any test fails., x-kiln: { if: tests.failed > 0, maxVisits: 1 } }
        - { stage: end, when: Every test passes., x-kiln: { otherwise: true } }
`

describe('TaskRunner and the sandbox', () => {
  it('starts no task until agents can run in it, and says why', async () => {
    let problems = [{ problem: "shuru isn't installed.", fix: 'brew install shuru' }]
    const k = kiln({ plan: [PLAN] }, { checkSetup: async () => problems, checkEveryMs: 50 })
    const id = k.add()
    k.runner.start()
    await until(() => k.runner.setupProblems.length > 0)
    expect(k.runner.setupProblems).toEqual(problems)
    expect(k.store.get(id)?.state).toBe('queued')
    k.runner.wake()
    expect(k.store.history(id)).toHaveLength(1)

    problems = []
    await until(() => k.store.get(id)?.state === 'waiting')
    expect(k.runner.setupProblems).toEqual([])
  })

  it('commits what each stage changed, from outside', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('start: { to: plan }', 'start: { to: build }'))
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(path.join(k.worktree(id), 'child.pid')))
    writeFileSync(path.join(k.worktree(id), 'hello.txt'), 'hello')
    writeFileSync(path.join(k.worktree(id), '.git'), 'gitdir: /somewhere/else\n')
    writeFileSync(path.join(k.worktree(id), 'release'), '')
    await k.runner.idle()

    const done = k.store.history(id).find((e) => e.type === 'visit.finished')
    const commit = done?.type === 'visit.finished' ? done.commit : undefined
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: k.worktree(id), encoding: 'utf8' }).trim()
    expect(git('log', '-1', '--format=%H %s')).toBe(`${commit} build: Fix export`)
    expect(git('show', 'HEAD:hello.txt')).toBe('hello')
    expect(git('status', '--porcelain')).toBe('')
  })

  it('fails a stage that left another repository behind', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('start: { to: plan }', 'start: { to: build }'))
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(path.join(k.worktree(id), 'child.pid')))
    execFileSync('git', ['init', '--quiet', path.join(k.worktree(id), 'lib')])
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'x'], { cwd: path.join(k.worktree(id), 'lib') })
    writeFileSync(path.join(k.worktree(id), 'release'), '')
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringContaining('build: there is another git repository in lib') })
  })
})

describe('TaskRunner backup check', () => {
  it('picks up a change that nothing announced', async () => {
    const k = kiln({ plan: [PLAN] }, { checkEveryMs: 50 })
    k.runner.start()
    const id = k.add()
    await until(() => k.store.get(id)?.state === 'waiting')
  })

  it('changes nothing when all is well, and leaves tasks that ended alone', async () => {
    const k = kiln({ plan: [PLAN] })
    const [waiting, ended] = [k.add(), k.add()]
    await k.runner.cancel(ended)
    k.runner.wake()
    await k.runner.idle()
    const before = k.store.changedSince(0)
    const history = [waiting, ended].map((id) => k.store.history(id))
    for (const runner of [k.runner, k.newRunner()]) {
      runner.wake()
      await runner.idle()
    }
    expect(k.store.changedSince(0)).toEqual(before)
    expect([waiting, ended].map((id) => k.store.history(id))).toEqual(history)
  })
})

describe('TaskRunner refusals', () => {
  it.each([
    ['a repository the factory lacks', (k: ReturnType<typeof setup>) => k.runner.factoryFor('a/b'), /doesn't list the repository "a\/b"/],
    ['a factory with mistakes', (k: ReturnType<typeof setup>) => {
      writeFileSync(path.join(k.factoryDir, 'factory.yaml'), 'name: x\n')
      return k.runner.factoryFor('your-name/your-repo')
    }, /the factory has mistakes:\nfactory\.yaml/],
    ['a factory Kiln cannot run yet', (k: ReturnType<typeof setup>) => {
      const file = path.join(k.factoryDir, 'factory.yaml')
      writeFileSync(file, readFileSync(file, 'utf8').replace('name: Simple', 'name: Simple\nsecrets: [KEY]'))
      return k.runner.factoryFor('your-name/your-repo')
    }, /can't run this factory yet.*\nfactory\.yaml:4: secrets/],
  ])('explains %s', (_, ask, expected) => {
    expect(() => ask(kiln())).toThrow(expected)
  })

  it('fails a task whose repository cannot be fetched', async () => {
    const k = kiln({}, { repos: { 'your-name/your-repo': '/no/such/repo' } })
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/^git fetch failed: .*no\/such\/repo/) })
  })

  it('never uses a worktree that holds other work', async () => {
    const k = kiln({ plan: [PLAN] })
    const first = k.add()
    k.runner.wake()
    await k.runner.idle()
    writeFileSync(path.join(k.worktree(first), 'mine.txt'), 'unsaved')
    // As if Kiln had stopped before saving that it made the worktree.
    const again = new Repositories(path.join(k.home, 'repos'), { 'your-name/your-repo': k.repo })
    await expect(again.createWorktree('your-name/your-repo', first, k.worktree(first))).rejects.toThrow(/already holds other work/)
    expect(existsSync(path.join(k.worktree(first), 'mine.txt'))).toBe(true)
  })
})

describe('TaskRunner after the computer stopped while git worked', () => {
  /** Kiln up to the point where it asks git for the worktree. */
  const cutOff = async (left: (git: (...args: string[]) => void, worktree: string, copy: string) => void) => {
    const k = kiln({ plan: [PLAN] })
    const id = k.add()
    k.store.record(id, { state: 'running' })
    const copy = path.join(k.home, 'repos', 'your-name', 'your-repo.git')
    mkdirSync(copy, { recursive: true })
    const git = (...args: string[]) => execFileSync('git', ['-C', copy, ...args])
    git('init', '--quiet', '--bare')
    git('fetch', '--quiet', k.repo, '+refs/heads/*:refs/remotes/origin/*')
    mkdirSync(path.dirname(k.worktree(id)), { recursive: true })
    writeFileSync(`${k.worktree(id)}.unfinished`, '')
    left(git, k.worktree(id), copy)
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'waiting' })
    expect(readFileSync(path.join(k.worktree(id), 'README.md'), 'utf8')).toBe('A throwaway repository.\n')
  }

  it('makes the worktree again when only its branch was there', () =>
    cutOff((git) => git('branch', 'kiln2/1', 'refs/remotes/origin/trunk')))

  it('makes the worktree again when half of its files were there', () =>
    cutOff((git, worktree) => {
      git('worktree', 'add', '--quiet', '-b', 'kiln2/1', worktree, 'refs/remotes/origin/trunk')
      writeFileSync(path.join(worktree, 'README.md'), 'A thr')
    }))

  it('clears the locks that git left', () =>
    cutOff((_, __, copy) => {
      writeFileSync(path.join(copy, 'config.lock'), '')
      writeFileSync(path.join(copy, 'refs', 'remotes', 'origin', 'trunk.lock'), '')
    }))

  it('never takes over a branch that it did not make', async () => {
    const k = kiln({ plan: [PLAN] })
    const first = k.add()
    k.runner.wake()
    await k.runner.idle()
    rmSync(k.worktree(first), { recursive: true })
    const again = new Repositories(path.join(k.home, 'repos'), { 'your-name/your-repo': k.repo })
    await expect(again.createWorktree('your-name/your-repo', first, k.worktree(first))).rejects.toThrow(/branch kiln2\/1 already exists/)
  })
})

describe('TaskRunner with a parallel group', () => {
  const factory = () => {
    const { root, write } = copyExample('simple')
    write('factory.yaml', `
schemaVersion: "0.2.0"
name: Reviews
workerDefaults: { model: sonnet }
repositories:
  - { owner: your-name, name: your-repo }
blueprint:
  worker: lead
  start: { to: reviews }
  stages:
    reviews:
      worker: planner
      x-kiln: { parallel: true }
      start: { to: bugs }
      stages:
        bugs: { worker: builder, prompt: Find bugs., to: end }
        safety: { worker: builder, prompt: Find risks., to: end }
      to: end
`)
    return root
  }
  const copyOf = (k: ReturnType<typeof setup>, id: number, stage: string) => path.join(k.home, 'tasks', String(id), 'copies', `reviews#1.${stage}`)

  it('runs its stages together in copies of the files, also over a restart, and keeps only their answers', async () => {
    const k = kiln({}, { command: FAKE_YAK }, factory())
    const id = k.add()
    k.runner.wake()
    const bothRun = () => ['bugs', 'safety'].every((stage) => existsSync(path.join(copyOf(k, id, stage), 'child.pid')))
    await until(bothRun)
    expect(existsSync(path.join(k.worktree(id), 'child.pid'))).toBe(false)

    k.runner.close()
    const next = k.newRunner()
    next.wake()
    writeFileSync(path.join(copyOf(k, id, 'safety'), 'release'), '')
    await until(() => k.store.history(id).some(({ type }) => type === 'visit.finished'))
    expect(k.store.get(id)?.state).toBe('running')
    expect(k.store.summary(k.store.get(id)!).visit).toBe('reviews#1/bugs#1')
    writeFileSync(path.join(copyOf(k, id, 'bugs'), 'release'), '')
    await next.idle()

    expect(k.store.get(id)).toMatchObject({ state: 'done', reason: 'No file was changed, so there is no pull request.' })
    const history = k.store.history(id)
    expect(history.flatMap((e) => (e.type === 'visit.started' || e.type === 'visit.finished' ? [e.visit] : []))).toEqual(['reviews#1/bugs#1', 'reviews#1/safety#1', 'reviews#1/safety#1', 'reviews#1/bugs#1'])
    expect(existsSync(copyOf(k, id, 'bugs'))).toBe(false)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('lets the others finish when one fails, and does only that one again', async () => {
    const k = kiln({ safety: ['All safe.'] }, {}, factory())
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/^bugs: /) })
    expect(k.store.history(id)).toContainEqual(expect.objectContaining({ type: 'visit.finished', visit: 'reviews#1/safety#1' }))

    k.runner.retry(id, { position: k.store.get(id)!.position, by: 'me' })
    await k.runner.idle()
    const visits = k.store.history(id).flatMap((e) => (e.type === 'visit.started' ? [e.visit] : []))
    expect(visits).toEqual(['reviews#1/bugs#1', 'reviews#1/safety#1', 'reviews#1/bugs#2'])
  })

  it('stops all of them when the task is cancelled', async () => {
    const k = kiln({}, { command: FAKE_YAK }, factory())
    const id = k.add()
    k.runner.wake()
    const children = ['bugs', 'safety'].map((stage) => path.join(copyOf(k, id, stage), 'child.pid'))
    await until(() => children.every((file) => existsSync(file) && readFileSync(file, 'utf8') !== ''))
    const pids = children.map((file) => Number(readFileSync(file, 'utf8')))
    expect(await k.runner.cancel(id)).toBe(true)
    expect(await Promise.all(pids.map((pid) => isAlive(pid)))).toEqual([false, false])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
})

describe('TaskRunner while agents work', () => {
  const release = (k: ReturnType<typeof setup>, id: number) => writeFileSync(path.join(k.worktree(id), 'release'), '')
  const childOf = (k: ReturnType<typeof setup>, id: number) => path.join(k.worktree(id), 'child.pid')
  const oneStage = (k: ReturnType<typeof setup>) => {
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('start: { to: plan }', 'start: { to: build }'))
  }

  it('starts the next queued task as soon as a place is free', async () => {
    const k = kiln({}, { command: FAKE_YAK, tasksAtOnce: 2 })
    oneStage(k)
    const [a, b, c] = [k.add('a'), k.add('b'), k.add('c')]
    k.runner.wake()
    await until(() => existsSync(childOf(k, a)) && existsSync(childOf(k, b)))
    k.runner.wake()
    expect(k.store.get(c)?.state).toBe('queued')

    release(k, a)
    await until(() => existsSync(childOf(k, c)))
    expect(k.store.list().map(({ state }) => state)).toEqual(['done', 'running', 'running'])
  })

  it('stops the agent and everything it started when cancelled', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    oneStage(k)
    const id = k.add()
    const queued = k.add()
    k.runner.wake()
    await until(() => existsSync(childOf(k, id)) && k.store.history(id).some((e) => e.type === 'visit.started'))
    const child = Number(readFileSync(childOf(k, id), 'utf8'))
    expect(await isAlive(child)).toBe(true)

    expect(await k.runner.cancel(id)).toBe(true)
    expect(await isAlive(child)).toBe(false)
    expect(k.store.get(id)?.state).toBe('cancelled')
    expect(await k.runner.cancel(id)).toBe(false)
    expect(k.store.get(queued)?.state).toBe('running')
  })

  it('cancels a task that is still being prepared or waits in the queue', async () => {
    const k = kiln({ plan: [PLAN] }, { tasksAtOnce: 1 })
    const [first, second] = [k.add(), k.add()]
    k.runner.wake()
    expect(await k.runner.cancel(second)).toBe(true)
    expect(await k.runner.cancel(first)).toBe(true)
    expect(k.store.list().map(({ state }) => state)).toEqual(['cancelled', 'cancelled'])
    expect(k.store.history(second).map(({ type }) => type)).toEqual(['added', 'state'])
  })

  it('goes on with a run that kept going while Kiln was stopped, and starts nothing twice', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    oneStage(k)
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(childOf(k, id)))
    k.runner.close()

    const next = k.newRunner()
    next.wake()
    release(k, id)
    await next.idle()
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('done')
    expect(k.store.history(id).filter(({ type }) => type === 'visit.started')).toHaveLength(1)
  })

  it('fails a task whose run disappeared', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    oneStage(k)
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(childOf(k, id)))
    const [run] = readdirSync(path.join(k.home, 'tasks', String(id), 'runs'))
    const journal = path.join(k.home, 'tasks', String(id), 'runs', run!, 'journal.jsonl')
    await until(() => existsSync(journal) && readFileSync(journal, 'utf8') !== '')
    process.kill(JSON.parse(readFileSync(journal, 'utf8')).pid, 'SIGKILL')
    await k.runner.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: 'build: its process ended before it was finished' })
    process.kill(Number(readFileSync(childOf(k, id), 'utf8')), 'SIGKILL')
  })

  it('fails a task whose run died while Kiln was stopped, and leaves the program that got its pid alone', async () => {
    const k = kiln({}, { command: FAKE_YAK })
    oneStage(k)
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(childOf(k, id)))
    k.runner.close()
    const [run] = readdirSync(path.join(k.home, 'tasks', String(id), 'runs'))
    const journal = path.join(k.home, 'tasks', String(id), 'runs', run!, 'journal.jsonl')
    const text = readFileSync(journal, 'utf8')
    process.kill(JSON.parse(text).pid, 'SIGKILL')
    process.kill(Number(readFileSync(childOf(k, id), 'utf8')), 'SIGKILL')
    await k.runner.idle()

    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    writeFileSync(journal, JSON.stringify({ ...JSON.parse(text), pid: other.pid }) + '\n')
    const next = k.newRunner()
    next.wake()
    await next.idle()
    expect(k.store.get(id)).toMatchObject({ state: 'failed', reason: 'build: its process ended before it was finished' })
    expect(await isAlive(other.pid!)).toBe(true)
    other.kill()
  })

  it('stops an agent whose yak was killed', async () => {
    const k = kiln({}, { command: [...FAKE_YAK, '--same-group'] })
    oneStage(k)
    const id = k.add()
    k.runner.wake()
    await until(() => existsSync(childOf(k, id)))
    const [run] = readdirSync(path.join(k.home, 'tasks', String(id), 'runs'))
    process.kill(JSON.parse(readFileSync(path.join(k.home, 'tasks', String(id), 'runs', run!, 'journal.jsonl'), 'utf8')).pid, 'SIGKILL')
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('failed')
    expect(await isAlive(Number(readFileSync(childOf(k, id), 'utf8')))).toBe(false)
  })
})
