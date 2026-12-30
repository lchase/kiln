import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { stopProcessesWith } from '../../src/run/process-tree.js'
import { copyExample, EXAMPLES } from '../factory/helpers.js'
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

interface Scenario {
  make: () => ReturnType<typeof setup>
  env?: Record<string, string>
  /** What the history must hold at the end. */
  finished: string[]
  answered: string[]
}

const STRAIGHT: Scenario = {
  make: () => setup({ plan: [{ steps: ['Do it'] }], build: ['Built it.'] }),
  finished: ['plan#1', 'build#1'],
  answered: ['plan#1/plan_ok'],
}

/** Tests fail once, inside a group, and then you send the group back once. */
const LOOP: Scenario = {
  make: () => {
    const factory = copyExample('simple')
    factory.write('schemas/tests.json', readFileSync(path.join(EXAMPLES, 'delivery', 'schemas', 'tests.json'), 'utf8'))
    factory.write('factory.yaml', LOOP_FACTORY)
    const tests = (failed: number) => ({ failed, output: '' })
    return setup({ build: ['Built it.'], test: [tests(1)], 'test-2': [tests(0)] }, {}, factory.root)
  },
  env: { SEND_BACK: '1' },
  finished: ['work#1/build#1', 'work#1/test#1', 'work#1/build#2', 'work#1/test#2', 'work#2/build#1', 'work#2/test#1'],
  answered: ['work#1/ok', 'work#2/ok'],
}

/** Two stages at the same time, then one that commits. */
const TOGETHER: Scenario = {
  make: () => {
    const factory = copyExample('simple')
    factory.write('factory.yaml', TOGETHER_FACTORY)
    return setup({ bugs: ['None.'], safety: ['Safe.'], build: ['Built it.'] }, {}, factory.root)
  },
  finished: ['build#1', 'reviews#1/bugs#1', 'reviews#1/safety#1'],
  answered: [],
}

const TOGETHER_FACTORY = `
schemaVersion: "0.2.0"
name: Together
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
      to: build
    build: { worker: builder, prompt: Build it., to: end }
`

const LOOP_FACTORY = `
schemaVersion: "0.2.0"
name: Loop
workerDefaults: { model: sonnet }
repositories:
  - { owner: your-name, name: your-repo }
blueprint:
  worker: lead
  start: { to: work }
  stages:
    work:
      worker: planner
      start: { to: build }
      stages:
        build: { worker: builder, prompt: Build it., to: test }
        test:
          worker: builder
          prompt: Test it.
          x-kiln: { artifacts: { tests: { schema: schemas/tests.json } } }
          to:
            - { stage: build, when: Any test fails., x-kiln: { if: tests.failed > 0, maxVisits: 2 } }
            - { stage: end, when: Every test passes., x-kiln: { otherwise: true } }
      gates:
        ok: { prompt: Is it right?, outputs: Yes or no. }
      to: end
`

function newKiln({ make, env: extra }: Scenario) {
  const k = make()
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
      const env = { ...process.env, PATH, REAL_PATH: process.env.PATH, GIT_CALLS: calls, KILL_AT: killAt, ...extra }
      const child = spawn(process.execPath, ['--import', TSX, KILN, k.home, k.factoryDir, k.repo], { env })
      let output = ''
      child.stdout.on('data', (chunk) => (output += chunk))
      child.stderr.on('data', (chunk) => (output += chunk))
      // Not `close`: git can outlive Kiln and keep its output open.
      const timeout = setTimeout(() => child.kill('SIGTERM'), 120_000)
      child.once('exit', (_, signal) => {
        clearTimeout(timeout)
        resolve({ killed: signal === 'SIGKILL', output })
      })
    })
  return { k, run, gitCalls: () => readFileSync(calls, 'utf8').split('\n').length - 1 }
}

/** Kills Kiln at one point, and its run too if asked, starts it again, and says what is wrong with how the task ended. */
async function stopAt(scenario: Scenario, point: string, withRun: boolean): Promise<string[]> {
  const { k, run } = newKiln(scenario)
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
    ...wrong(`a step is missing: ${visitsOf('visit.finished')}`, lost || visitsOf('visit.finished').sort().join() === scenario.finished.toSorted().join()),
    ...wrong(`the approval is missing: ${visitsOf('approval.answered')}`, lost || visitsOf('approval.answered').join() === scenario.answered.join()),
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

interface Point {
  at: string
  withRun: boolean
}

// STOP_SHARD, such as `1/3`, checks every third point from the first on, so that CI can share the points between
// machines. Without it, all of them are checked.
const [shard = 1, shards = 1] = (process.env.STOP_SHARD || '1/1').split('/').map(Number)
if (!(Number.isInteger(shard) && Number.isInteger(shards) && shard >= 1 && shard <= shards)) {
  throw new Error(`STOP_SHARD must look like 1/3, not ${process.env.STOP_SHARD}`)
}

/** What went wrong at each of these points, or at this shard's part of them. */
async function stopAtEach(scenario: Scenario, all: Point[]): Promise<string[]> {
  const points = all.filter((_, index) => index % shards === shard - 1)
  const problems: string[] = []
  const worker = async () => {
    for (let next = points.shift(); next; next = points.shift()) {
      const { at, withRun } = next
      const found = await stopAt(scenario, at, withRun)
      problems.push(...found.map((problem) => `${at}${withRun ? ' with its run' : ''}: ${problem}`))
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return problems
}

const range = (name: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => `${name}:${from + index}`)

it('ends right wherever Kiln, or Kiln and its run, is killed', async () => {
  const whole = newKiln(STRAIGHT)
  const { output } = await whole.run()
  // Without it, the run never ended, and its output says why.
  expect(output).toMatch(/saves:\d+/)
  const saves = Number(/saves:(\d+)/.exec(output)?.[1])
  const gitCalls = whole.gitCalls()
  expect(whole.k.store.list()[0]).toMatchObject({ state: 'done' })
  expect(saves).toBeGreaterThan(8)
  expect(gitCalls).toBeGreaterThan(8)

  const saved = [...range('before', 1, saves), ...range('after', 1, saves - 1)]
  const points = [
    ...[...saved, ...range('git', 1, gitCalls)].map((at) => ({ at, withRun: false })),
    ...saved.map((at) => ({ at, withRun: true })),
  ]
  expect(await stopAtEach(STRAIGHT, points)).toEqual([])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
})
=======
}, 720_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

it('ends right wherever it is killed from round two on', async () => {
  const { output } = await newKiln(LOOP).run()
  expect(output).toMatch(/saves:\d+/)
  const saves = Number(/saves:(\d+)/.exec(output)?.[1])
  const roundTwo = Number(/round-two:(\d+)/.exec(output)?.[1])
  expect(roundTwo).toBeGreaterThan(4)
  expect(saves).toBeGreaterThan(roundTwo + 8)

  const saved = [...range('before', roundTwo, saves), ...range('after', roundTwo, saves - 1)]
  // With its run too only while round two is at work: a killed run always ends the task there.
  const working = [...range('before', roundTwo, roundTwo + 3), ...range('after', roundTwo, roundTwo + 3)]
  expect(await stopAtEach(LOOP, [...saved.map((at) => ({ at, withRun: false })), ...working.map((at) => ({ at, withRun: true }))])).toEqual([])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
})
=======
}, 720_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

it('ends right wherever it is killed with two stages at the same time', async () => {
  const whole = newKiln(TOGETHER)
  const { output } = await whole.run()
  expect(output).toMatch(/saves:\d+/)
  const saves = Number(/saves:(\d+)/.exec(output)?.[1])
  const gitCalls = whole.gitCalls()
  expect(saves).toBeGreaterThan(4)
  expect(gitCalls).toBeGreaterThan(8)

  const points = [...range('before', 1, saves), ...range('after', 1, saves - 1), ...range('git', 1, gitCalls)]
  expect(await stopAtEach(TOGETHER, points.map((at) => ({ at, withRun: false })))).toEqual([])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
})
=======
}, 720_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
