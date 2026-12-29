import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { runDirFor, type AdapterId, type JournalEnvelope, type RunRef } from '@lchase/yak'
import type { CheckResult, CurrentCheck } from '../task.js'
import { sandboxCommand, type SandboxConfig } from './sandbox.js'
import { endOf, inOrder, quoted } from './visit.js'
import { followYak } from './yak-run.js'

/** A command that hangs is stopped after this time, and counts as failed. */
const MINUTES = 20
const SETUP = 'setup'

export interface ChecksOptions {
  /** Names this run in yak, and the visit it is about. */
  runId: string
  visit: string
  /** The repository's own commands. */
  setup?: string[]
  checks: string[]
  /** A fresh copy of the commit, so nothing that an agent left outside git can make a check pass. */
  folder: string
  /** Where the task's runs are kept. */
  taskDir: string
  adapter: AdapterId
  /** Undefined runs the commands on this computer. Only tests do that. */
  sandbox?: SandboxConfig
  command?: [string, ...string[]]
  signal: AbortSignal
  /** Told about each command when it starts. After a restart, about the earlier ones too. */
  onCheck?: (check: Pick<CurrentCheck, 'command' | 'place' | 'startedAt'>) => void
}

/** Runs every check, also after one fails, so that all failures can be fixed at once. Throws when they couldn't be run. */
export async function runChecks(opts: ChecksOptions): Promise<CheckResult[] | 'cancelled'> {
  const { runId, visit, setup, checks, folder, taskDir, adapter, command, signal, onCheck } = opts
  const ref: RunRef = { cwd: folder, runId, runsDir: path.join(taskDir, 'runs') }
  // yak reuses a result when a step and its inputs are the same, and the run's name never is.
  const onEvent = (event: JournalEnvelope) => {
    if (event.t !== 'step.started') return
    const index = checks.findIndex((_, at) => stepName(at) === event.stepId)
    if (index !== -1) onCheck?.({ command: checks[index]!, place: { number: index + 1, of: checks.length }, startedAt: event.at })
    else if (setup && event.stepId === SETUP) onCheck?.({ command: setup.join('; '), startedAt: event.at })
  }
  const launch = { file: path.join(taskDir, 'checks', `${runId}.json`), workflow: () => checksWorkflow(opts), adapter, input: { visit, runId }, command, onEvent }
  const events = await followYak(ref, launch, signal)
  if (events === 'cancelled') return 'cancelled'

  const read = (step: string, name: string): CheckResult | undefined => {
    const file = path.join(runDirFor(ref), 'artifacts', `${step}.json`)
    if (!existsSync(file)) return undefined
    const { exitCode, stdout = '' } = JSON.parse(readFileSync(file, 'utf8')) as { exitCode: number; stdout?: string }
    return { command: name, exitCode, output: endOf(stdout) }
  }
  const prepared = setup && read(SETUP, setup.join('; '))
  if (prepared && prepared.exitCode !== 0) return [{ ...prepared, isSetup: true }]

  const last = events.at(-1)
  if (last?.t !== 'run.finished') throw new Error('The checks ended before they were finished')
  if (last.reason === 'cancelled') return 'cancelled'
  const results = checks.map((check, index) => read(stepName(index), check))
  if (last.status !== 'ok' || !results.every((result) => result !== undefined)) {
    const failure = events.findLast((event) => event.t === 'step.failed')
    throw new Error(`The checks couldn't be run${failure?.t === 'step.failed' ? `: ${failure.failure.detail}` : ''}`)
  }
  return results
}

const stepName = (index: number) => `check_${index + 1}`

/** Each command is a step of its own, one after the other. */
export function checksWorkflow({ setup, checks, sandbox }: Pick<ChecksOptions, 'setup' | 'checks' | 'sandbox'>): object {
  const step = (id: string, needs: string[], run: string, more: object = {}) => ({
    id, needs, produces: id, ...more, command: { run, failOn: 'never', ...(sandbox ? sandboxCommand(sandbox) : {}) },
  })
  const before = setup ? [step(SETUP, ['input'], limited(inOrder(setup)))] : []
  return {
    name: 'checks',
    version: '1',
    steps: [
      ...before,
      ...checks.map((check, index) =>
        step(
          stepName(index),
          ['input', ...(setup ? [SETUP] : []), ...(index > 0 ? [stepName(index - 1)] : [])],
          `exec 2>&1\n${limited(check)}`,
          setup ? { skipIf: `${SETUP}.exitCode != 0` } : {},
        ),
      ),
    ],
  }
}

const limited = (command: string) => `timeout -k 10 ${MINUTES * 60} sh -c ${quoted(command)}`
