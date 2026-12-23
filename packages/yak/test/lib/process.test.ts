import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cancelRun,
  createRunId,
  followRun,
  readPendingRequest,
  resumeRun,
  RunLaunchError,
  startRun,
  writeAnswer,
  type RunProcess,
} from '../../src/lib/index.js'

const TSX = import.meta.resolve('tsx')
const CLI = path.join(process.cwd(), 'src', 'cli', 'index.ts')
// The published CLI is a bundle. Tests run it from source in one process.
const command: [string, ...string[]] = [process.execPath, '--import', TSX, CLI]

const step = (id: string, run: string) => `  - id: ${id}\n    command: { run: ${JSON.stringify(run)} }\n`
const GATE = `  - id: approve
    gate:
      schema: { inline: { type: object, properties: { ok: { type: boolean } }, required: [ok] } }
      render: { inline: "Go?" }
    produces: approval
`

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('yak as a library', () => {
  let cwd: string
  const started: RunProcess[] = []

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'yak-lib-'))
  })
  afterEach(async () => {
    for (const run of started.splice(0)) await cancelRun(run)
  })

  const workflow = async (...steps: string[]) => {
    const file = path.join(cwd, 'wf.yaml')
    await writeFile(file, `name: wf\nversion: "1"\nsteps:\n${steps.join('')}`)
    return file
  }
  const start = async (file: string, opts: { runId?: string; tag?: string } = {}) => {
    const run = await startRun({ cwd, workflow: file, adapter: 'mock', command, ...opts })
    started.push(run)
    return run
  }
  const events = async (run: RunProcess) => {
    const seen: string[] = []
    for await (const { event } of followRun(run, { after: run.position, until: run.exited })) seen.push(event.t)
    return seen
  }

  it('starts a run in its own process, under the id it was given', async () => {
    const runId = createRunId()
    const run = await start(await workflow(step('a', 'echo hi')), { runId, tag: '-odd tag' })

    expect(run.runId).toBe(runId)
    expect(run.pid).not.toBe(process.pid)
    expect(await events(run)).toEqual(['run.started', 'step.started', 'step.completed', 'run.finished'])
    expect(await run.exited).toEqual({ code: 0, signal: null })
    expect(await readFile(run.logFile, 'utf8')).toContain(`run ${runId} finished: ok`)
  })

  it('refuses to start the same id twice', async () => {
    const runId = createRunId()
    const file = await workflow(step('a', 'echo x >> ran.txt'))
    const results = await Promise.allSettled([start(file, { runId }), start(file, { runId })])

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const refused = results.find((r) => r.status === 'rejected')
    expect(refused?.reason).toBeInstanceOf(RunLaunchError)
    expect(String(refused?.reason)).toContain('already exists')
    await Promise.all(started.map((r) => r.exited))
    expect(await readFile(path.join(cwd, 'ran.txt'), 'utf8')).toBe('x\n')
  })

  it("rejects with yak's own message when the workflow cannot start", async () => {
    await expect(start(path.join(cwd, 'missing.yaml'))).rejects.toThrow(/missing\.yaml/)
  })

  it('rejects when the command cannot be run', async () => {
    const file = await workflow(step('a', 'true'))
    await expect(startRun({ cwd, workflow: file, command: ['/no/such/yak'] })).rejects.toThrow(/ENOENT/)
  })

  it('keeps everything out of cwd when given another runs directory', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'yak-home-'))
    const file = path.join(home, 'wf.yaml')
    await writeFile(file, `name: wf\nversion: "1"\nsteps:\n${step('a', 'pwd > where.txt')}${GATE}`)
    const runsDir = path.join(home, 'runs')
    const run = await startRun({ cwd, runsDir, workflow: file, adapter: 'mock', command })
    started.push(run)
    await events(run)

    await writeAnswer(run.runDir, 'approve', { ok: true })
    const resumed = await resumeRun({ cwd, runsDir, runId: run.runId, command })
    started.push(resumed)
    expect((await events(resumed)).at(-1)).toBe('run.finished')
    expect((await resumed.exited).code).toBe(0)
    expect(await cancelRun(resumed)).toMatchObject({ status: 'already-terminal' })

    expect(await readdir(cwd)).toEqual(['where.txt'])
    expect((await readdir(home)).sort()).toEqual(['.yak', 'runs', 'wf.yaml'])
  })

  it('exits at a gate and resumes in a new process once answered', async () => {
    const run = await start(await workflow(GATE))
    expect((await events(run)).at(-1)).toBe('run.finished')
    expect((await run.exited).code).toBe(78)
    expect(await readPendingRequest(run.runDir, 'approve')).toMatchObject({ kind: 'gate', rendered: 'Go?' })

    await writeAnswer(run.runDir, 'approve', { ok: true })
    const resumed = await resumeRun({ cwd, runId: run.runId, command })
    started.push(resumed)
    expect(resumed.pid).not.toBe(run.pid)
    const seen = await events(resumed)
    expect(seen[0]).toBe('run.resumed')
    expect(seen).toContain('gate.answered')
    expect((await resumed.exited).code).toBe(0)
  })

  it('cancels a run and everything it started', async () => {
    const run = await start(await workflow(step('a', 'sleep 60 & echo $! > child.pid; wait')))
    for await (const { event } of followRun(run)) if (event.t === 'step.started') break
    const pidFile = path.join(cwd, 'child.pid')
    while (!existsSync(pidFile) || (await readFile(pidFile, 'utf8')) === '') await new Promise((r) => setTimeout(r, 20))

    expect(await cancelRun(run)).toMatchObject({ status: 'cancelled' })
    await run.exited
    // An orphan the container's init has not reaped yet still has a pid.
    const child = Number(await readFile(pidFile, 'utf8'))
    const state = isAlive(child) ? execFileSync('ps', ['-o', 'stat=', '-p', String(child)]).toString() : ''
    expect(state === '' || state.startsWith('Z')).toBe(true)
  })

  it('keeps running after its launcher is killed', async () => {
    const file = await workflow(step('a', 'sleep 1'), step('b', 'echo done > done.txt'))
    const runId = createRunId()
    const lib = pathToFileURL(path.join(process.cwd(), 'src', 'lib', 'index.ts')).href
    const script = `
      import { startRun } from ${JSON.stringify(lib)}
      await startRun(${JSON.stringify({ cwd, workflow: file, runId, adapter: 'mock', command })})
      console.log('started')
      setInterval(() => {}, 1000)
    `
    const launcher = spawn(process.execPath, ['--import', TSX, '--input-type=module', '-e', script])
    await new Promise((resolve) => launcher.stdout.once('data', resolve))
    launcher.kill('SIGKILL')

    const seen: string[] = []
    for await (const { event } of followRun({ cwd, runId })) seen.push(event.t)
    expect(seen.at(-1)).toBe('run.finished')
    expect(existsSync(path.join(cwd, 'done.txt'))).toBe(true)
  })
})
