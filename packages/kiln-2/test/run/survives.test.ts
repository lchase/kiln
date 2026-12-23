import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { stopProcessesWith } from '../../src/run/process-tree.js'
import { setup } from './setup.js'

const KILN = path.join(import.meta.dirname, 'kiln-process.ts')
const TSX = import.meta.resolve('tsx')
const kilns: ReturnType<typeof setup>[] = []
afterAll(() => {
  for (const { store } of kilns) store.close()
})

/** Stands in for git on Kiln's PATH. It counts calls, and kills Kiln at the one in KILL_AT, such as `git:3`. Git itself
 * then goes on for a while, as it does when only Kiln was killed. */
const GIT = `#!/bin/sh
echo call >> "$GIT_CALLS"
PATH="$REAL_PATH"
if [ "$KILL_AT" = "git:$(wc -l < "$GIT_CALLS" | tr -d ' ')" ]; then kill -9 $PPID; sleep 2; fi
exec git "$@"
`

function newKiln() {
  const k = setup({ plan: [{ steps: ['Do it'] }], build: ['Built it.'] })
  kilns.push(k)
  const dir = path.dirname(k.home)
  const bin = path.join(dir, 'bin')
  const calls = path.join(dir, 'git-calls')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'git'), GIT)
  chmodSync(path.join(bin, 'git'), 0o755)

  const run = (killAt = '') =>
    new Promise<{ killed: boolean; output: string }>((resolve) => {
      writeFileSync(calls, '')
      const PATH = `${bin}${path.delimiter}${process.env.PATH}`
      const env = { ...process.env, PATH, REAL_PATH: process.env.PATH, GIT_CALLS: calls, KILL_AT: killAt }
      const child = spawn(process.execPath, ['--import', TSX, KILN, k.home, k.factoryDir, k.repo], { env })
      let output = ''
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stderr.on('data', (chunk) => (output += chunk))
      // Not `close`: git can outlive Kiln and keep its output open.
      const timeout = setTimeout(() => child.kill('SIGTERM'), 20_000)
      child.once('exit', (_, signal) => {
        clearTimeout(timeout)
        resolve({ killed: signal === 'SIGKILL', output })
      })
    })
  return { k, run, gitCalls: () => readFileSync(calls, 'utf8').split('\n').length - 1 }
}

/** Kills Kiln at one point, and its run too if asked, starts it again, and says what is wrong with how the task ended. */
async function stopAt(point: string, withRun: boolean): Promise<string[]> {
  const { k, run } = newKiln()
  const { killed } = await run(point)
  if (!killed) return ['it was never killed']
  if (withRun) await stopProcessesWith(path.join(k.home, 'tasks'))
  const { output } = await run()

  const [task] = k.store.list()
  if (!task) return ['the task is gone']
  const history = k.store.history(task.id)
  const visitsOf = (type: string) => history.flatMap((entry) => (entry.type === type && 'visit' in entry ? [entry.visit] : []))
  const wrong = (what: string, isRight: boolean) => (isRight ? [] : [what])
  const atMostOnce = [...visitsOf('visit.started'), ...visitsOf('approval.opened')]

  const lost = withRun && task.state === 'failed' && /its process ended|was cut off/.test(task.reason ?? '')
  return [
    ...wrong(`it ended as ${task.state}: ${task.reason} ${output}`, lost || task.state === 'done'),
    ...wrong(`something happened twice: ${atMostOnce}`, new Set(atMostOnce).size === atMostOnce.length),
    ...wrong(`a step is missing: ${visitsOf('visit.finished')}`, lost || visitsOf('visit.finished').join() === 'plan#1,build#1'),
    ...wrong(`the approval is missing: ${visitsOf('approval.answered')}`, lost || visitsOf('approval.answered').join() === 'plan#1/plan_ok'),
    // Every run that was made belongs to the history, so no agent did work that Kiln doesn't know of.
    ...wrong('there is a run too many', runsOf(k.home, task.id) <= visitsOf('visit.started').length),
  ]
}

function runsOf(home: string, id: number): number {
  try {
    return readdirSync(path.join(home, 'tasks', String(id), 'runs')).length
  } catch {
    return 0
  }
}

it('ends right wherever Kiln, or Kiln and its run, is killed', async () => {
  const whole = newKiln()
  const { output } = await whole.run()
  const saves = Number(/saves:(\d+)/.exec(output)?.[1])
  const gitCalls = whole.gitCalls()
  expect(whole.k.store.list()[0]).toMatchObject({ state: 'done' })
  expect(saves).toBeGreaterThan(8)
  expect(gitCalls).toBeGreaterThan(8)

  const each = (count: number, name: string) => Array.from({ length: count }, (_, index) => `${name}:${index + 1}`)
  const cases = [
    ...[...each(saves, 'before'), ...each(saves - 1, 'after'), ...each(gitCalls, 'git')].map((point) => ({ point, withRun: false })),
    ...[...each(saves, 'before'), ...each(saves - 1, 'after')].map((point) => ({ point, withRun: true })),
  ]
  const problems: string[] = []
  const worker = async () => {
    for (let next = cases.shift(); next; next = cases.shift()) {
      const { point, withRun } = next
      const found = await stopAt(point, withRun)
      problems.push(...found.map((problem) => `${point}${withRun ? ' with its run' : ''}: ${problem}`))
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  expect(problems).toEqual([])
}, 240_000)
