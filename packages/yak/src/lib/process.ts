import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cancelRun as cancelRunIn, type CancelOutcome } from '../engine/cancel.js'
import { followJournal, type FollowedEvent, type FollowOptions } from '../engine/follow.js'
import { journalPath } from '../engine/journal.js'
import { generateRunId } from '../engine/run.js'
import type { AdapterId, RunIsolation } from '../ir/types.js'

/** Names one run: the directory yak runs in, and the run's id. */
export interface RunRef {
  cwd: string
  runId: string
  /** Where runs are kept. Default: `.runs` in `cwd`. yak's cache and logs go
   * in `.yak` beside it. Set it to keep all of that out of `cwd`. */
  runsDir?: string
}

export interface LaunchOptions {
  /** Environment for the run's process. Default: this process's own. */
  env?: NodeJS.ProcessEnv
  /** The command that starts yak. It must become the yak process itself, not
   * a wrapper that spawns it, so its pid is the one yak records. Default:
   * this package's own CLI. */
  command?: [string, ...string[]]
}

export interface StartRunOptions extends LaunchOptions {
  cwd: string
  /** See `RunRef`. */
  runsDir?: string
  /** Path to the workflow YAML file. */
  workflow: string
  /** Use an id from `createRunId`, saved before this call, so a launcher
   * that stops midway knows which run it was starting. Starting the same
   * id twice rejects. Default: a new id. */
  runId?: string
  adapter?: AdapterId
  isolation?: RunIsolation
  /** Revision to fork the run's worktree from. Needs `isolation: 'worktree'`. */
  from?: string
  input?: Record<string, string>
  tag?: string
}

export interface ResumeRunOptions extends LaunchOptions, RunRef {}

export interface RunExit {
  code: number | null
  signal: NodeJS.Signals | null
}

export interface RunProcess extends RunRef {
  runDir: string
  pid: number
  /** Where this process's events begin. Pass it to `followRun` as `after`. */
  position: number
  /** The process's stdout and stderr. */
  logFile: string
  /** Settles when the process exits. Never rejects. This process stays alive
   * until then unless it calls `process.exit`, which leaves the run going. */
  exited: Promise<RunExit>
}

/** The run's process exited before it wrote anything to the journal. */
export class RunLaunchError extends Error {
  override name = 'RunLaunchError'
}

const OWN_CLI = fileURLToPath(new URL('./index.js', import.meta.url))

/** A new run id. Ids sort by the time they were made. */
export function createRunId(): string {
  return generateRunId()
}

export function runDirFor(ref: RunRef): string {
  return path.join(runsDirFor(ref), ref.runId)
}

function runsDirFor({ cwd, runsDir }: Omit<RunRef, 'runId'>): string {
  return path.resolve(cwd, runsDir ?? '.runs')
}

function sizeOf(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.size ?? 0
}

/**
 * Starts yak in its own process group with its output in a file, so it
 * outlives this process: a pipe would break when the launcher exits.
 * Resolves once the run has written its first event.
 */
async function launch(ref: RunRef, args: string[], opts: LaunchOptions): Promise<RunProcess> {
  const runDir = runDirFor(ref)
  const logFile = path.join(path.dirname(runsDirFor(ref)), '.yak', 'logs', `${ref.runId}.log`)
  mkdirSync(path.dirname(runDir), { recursive: true })
  mkdirSync(path.dirname(logFile), { recursive: true })

  const runsDirArgs = ref.runsDir === undefined ? [] : ['--runs-dir', runsDirFor(ref)]

  const position = sizeOf(journalPath(runDir))
  const logStart = sizeOf(logFile)
  const [program, ...programArgs] = opts.command ?? [process.execPath, OWN_CLI]

  const log = openSync(logFile, 'a')
  const child = spawn(program, [...programArgs, ...args, ...runsDirArgs], {
    cwd: ref.cwd,
    env: opts.env ?? process.env,
    detached: true,
    stdio: ['ignore', log, log],
  })
  closeSync(log)

  let spawnError: Error | undefined
  const exited = new Promise<RunExit>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', (err) => {
      spawnError = err
      resolve({ code: null, signal: null })
    })
  })

  const ownsRun = await sawFirstEvent(runDir, position, child.pid, exited)
  if (!ownsRun || child.pid === undefined) {
    const output = readFileSync(logFile).subarray(logStart).toString('utf8').trim()
    throw new RunLaunchError(spawnError?.message ?? (output || `yak exited before starting run ${ref.runId}`))
  }

  return { ...ref, runDir, pid: child.pid, position, logFile, exited }
}

/** Whether `pid` started or resumed the run before it exited. Checking the
 * pid matters when two launchers use the same id: the one that lost sees
 * the other's events, and possibly its `run.finished`. */
async function sawFirstEvent(
  runDir: string,
  after: number,
  pid: number | undefined,
  exited: Promise<RunExit>,
): Promise<boolean> {
  let hasExited = false
  void exited.then(() => (hasExited = true))

  let position = after
  for (;;) {
    const isLastLook = hasExited
    for await (const followed of followJournal(runDir, { after: position, until: exited })) {
      position = followed.position
      const { event } = followed
      if ((event.t === 'run.started' || event.t === 'run.resumed') && event.pid === pid) return true
    }
    if (isLastLook) return false
  }
}

/** Starts a workflow in its own process. Rejects with yak's message when
 * the run could not start, for example because the workflow is invalid. */
export async function startRun(opts: StartRunOptions): Promise<RunProcess> {
  const ref = { cwd: path.resolve(opts.cwd), runId: opts.runId ?? createRunId(), runsDir: opts.runsDir }
  const args = ['run', path.resolve(ref.cwd, opts.workflow), '--run-id', ref.runId]
  if (opts.adapter !== undefined) args.push(`--adapter=${opts.adapter}`)
  if (opts.isolation !== undefined) args.push(`--isolation=${opts.isolation}`)
  if (opts.from !== undefined) args.push(`--from=${opts.from}`)
  if (opts.tag !== undefined) args.push(`--tag=${opts.tag}`)
  for (const [key, value] of Object.entries(opts.input ?? {})) args.push(`--input=${key}=${value}`)
  return launch(ref, args, opts)
}

/** Continues a suspended or interrupted run in a new process. Answer its
 * open requests first, with `writeAnswer`. */
export async function resumeRun(opts: ResumeRunOptions): Promise<RunProcess> {
  const ref = { cwd: path.resolve(opts.cwd), runId: opts.runId, runsDir: opts.runsDir }
  return launch(ref, ['resume', ref.runId], opts)
}

/** Stops a run's process and everything it started. */
export async function cancelRun(ref: RunRef): Promise<CancelOutcome> {
  return cancelRunIn(ref.runId, { runsDir: runsDirFor(ref) })
}

/** Follows a run's events, past and new. See `followJournal`. */
export function followRun(ref: RunRef, opts: FollowOptions = {}): AsyncGenerator<FollowedEvent> {
  return followJournal(runDirFor(ref), opts)
}
