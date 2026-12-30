import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checksOf, testChangesOf, type HistoryEntry } from '../../src/task.js'
import { checksWorkflow } from '../../src/run/checks.js'
import { copyExample } from '../factory/helpers.js'
import { setup, until } from './setup.js'

let k: ReturnType<typeof setup> | undefined
afterEach(() => {
  k?.runner.close()
  k?.store.close()
  k = undefined
})

/** The mock agent changes no files, so the repository's setup does it here: once, for the first stage. */
const CHANGE = 'echo changed > made.txt'

async function run(checks: string[], { commandsHere = true, before = [CHANGE], stage = '', route = '', idle = true } = {}) {
  const factory = copyExample('simple')
  factory.replace('factory.yaml', '  - { owner: your-name, name: your-repo }', `  - { owner: your-name, name: your-repo, x-kiln: ${JSON.stringify({ setup: before, checks })} }`)
  if (stage) factory.replace('factory.yaml', '        artifacts:\n          plan:', `        ${stage}\n        artifacts:\n          plan:`)
  if (route) factory.replace('factory.yaml', '      to: build', `      ${route}`)
  k = setup({ plan: [{ steps: ['a'] }], build: ['Built.'] }, { commandsHere }, factory.root)
  const id = k.add()
  k.runner.wake()
  if (idle) await k.runner.idle()
  const { store, runner, home } = k
  const taskDir = path.join(home, 'tasks', String(id))
  const history = () => store.history(id)
  const visits = () => history().flatMap((entry) => (entry.type === 'visit.started' ? [entry.visit] : []))
  return { store, runner, id, taskDir, history, visits, task: () => store.get(id)! }
}

describe("the repository's checks", () => {
  it('run after a change on a fresh copy, all of them, and only then you are asked', async () => {
    const t = await run(['test -f made.txt && ls -A', 'echo two'])
    expect(t.task()).toMatchObject({ state: 'waiting', reason: 'Is this plan right?' })
    const finished = t.history().find((entry) => entry.type === 'checks.finished')
    expect(finished).toMatchObject({ visit: 'plan#1', results: [{ exitCode: 0, output: expect.stringContaining('made.txt') }, { command: 'echo two', exitCode: 0, output: 'two' }] })
    expect(readdirSync(path.join(t.taskDir, 'copies'))).toEqual([])

    // Build changes nothing, so there is nothing new to check.
    t.runner.answer(t.id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'ann' })
    await t.runner.idle()
    expect(t.task().state).toBe('done')
    expect(t.history().filter((entry) => entry.type === 'checks.finished')).toHaveLength(1)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('come with the tests that the change removed or skipped', async () => {
    const t = await run(['true'], { before: ['mkdir -p test && echo "it.skip(1)" > test/a.js && echo x > Makefile'] })
    expect(testChangesOf(t.history())).toEqual({ removed: [], skipped: [{ file: 'test/a.js', line: 1, text: 'it.skip(1)' }], checkFiles: ['Makefile'] })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  /** Only in the worktree, because the repository's setup runs in every copy too. */
  const make = (commands: string) => `case $PWD in *checks*) ;; *) mkdir -p test; ${commands};; esac`
  const newTests = (history: HistoryEntry[]) => checksOf(history)?.newTests

  it('are tried on the old code, where the new tests must fail', async () => {
    const t = await run(['echo built > out.txt', 'sh test/a.sh', 'touch ../../after'], { before: [make('echo 1 > code.js; echo "cat out.txt code.js" > test/a.sh')] })
    expect(newTests(t.history())).toEqual({ result: 'proven', results: [{ command: 'sh test/a.sh', exitCode: 1, output: expect.stringMatching(/built[^]*code\.js/) }] })
    expect(readdirSync(path.join(t.taskDir, 'copies'))).toEqual([])
    expect(t.task().reason).toBe('Is this plan right?')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  describe('with a test runner that Kiln knows', () => {
    const modules = path.join(import.meta.dirname, '..', '..', '..', '..', 'node_modules')
    /** Each test file writes down that it ran, and with which code. */
    const test = (name: string, body: string) => `import { appendFileSync } from "node:fs"; import { expect, it } from "vitest"; import { value } from "../code.js"; appendFileSync("../../ran", "${name} " + value + "\\n"); it("works", () => { ${body} })`
    const files = (body: string, more = '') => [
      `ln -sfn ${modules} node_modules`,
      make(`printf 'node_modules\n' > .gitignore; echo 'export const value = 2' > code.js; echo '{"type":"module","scripts":{"test":"vitest run"}}' > package.json; printf '%s\n' '${test('new', body)}' > test/new.test.js; ${more}`),
    ]
    const ran = (dir: string) => readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n')
    /** A repository that has a test already, so that the task only adds one. */
    const start = async (body: string, more = '') => {
      const factory = copyExample('simple')
      factory.replace('factory.yaml', '  - { owner: your-name, name: your-repo }', `  - { owner: your-name, name: your-repo, x-kiln: ${JSON.stringify({ setup: files(body, more), checks: ['npm test'] })} }`)
      k = setup({ plan: [{ steps: ['a'] }], build: ['Built.'] }, { commandsHere: true }, factory.root)
      const before = { 'code.js': 'export const value = 1\n', 'test/old.test.js': test('old', 'expect(value).toBeGreaterThan(0)'), 'package.json': '{"type":"module","scripts":{"test":"vitest run"}}\n', '.gitignore': 'node_modules\n' }
      for (const [name, text] of Object.entries(before)) writeFileSync(path.join(k.repo, name), text)
      k.git('add', '-A')
      k.git('commit', '--quiet', '-m', 'code')
      const id = k.add()
      k.runner.wake()
      await k.runner.idle()
      return { newTests: newTests(k.store.history(id)), ran: ran(path.join(k.home, 'tasks', String(id))) }
    }

    it('run only the new tests on the old code', async () => {
      const t = await start('expect(value).toBe(2)')
      expect(t.newTests).toMatchObject({ result: 'proven', results: [{ command: 'npm test -- test/new.test.js --coverage.enabled=false', exitCode: 1, output: expect.stringContaining('expected 1 to be 2') }] })
      // The whole run, the new test by itself, then the same on the old code.
      expect([...t.ran.slice(0, 2).sort(), ...t.ran.slice(2)]).toEqual(['new 2', 'old 2', 'new 2', 'new 1'])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
    })
=======
    }, 180_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

    it('need no whole run either when they prove nothing', async () => {
      const t = await start('expect(value).toBeGreaterThan(0)')
      expect(t.newTests).toMatchObject({ result: 'unproven', results: [{ exitCode: 0 }] })
      expect(t.ran).not.toContain('old 1')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
    })
=======
    }, 180_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

    it('run whole after all when another changed file could make an old test fail', async () => {
      const t = await start('expect(value).toBeGreaterThan(0)', 'echo 1 > test/helper.js')
      expect(t.newTests).toMatchObject({ result: 'unproven', results: [{ command: 'npm test' }] })
      expect(t.ran).toContain('old 1')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
    })
=======
    }, 180_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
  })

  it('let a route send the work back when the new tests prove nothing', async () => {
    const route = `to:
        - { stage: plan, when: Add a test that fails without it., x-kiln: { if: newTests.result == 'unproven', maxVisits: 1 } }
        - { stage: build, when: Anything else., x-kiln: { otherwise: true } }`
    const t = await run(['sh test/a.sh'], { before: [make('echo 1 > code.js; echo true > test/a.sh')], route })
    expect(newTests(t.history())).toMatchObject({ result: 'unproven', results: [{ exitCode: 0 }] })
    t.runner.answer(t.id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'ann' })
    await t.runner.idle()
    expect(t.visits()).toEqual(['plan#1', 'plan#2'])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('say when there is nothing to try, or no way to', async () => {
    const results: unknown[] = []
    for (const [commands, check] of [['echo 1 > code.js', 'sh -c true'], ['echo true > test/a.sh', 'sh test/a.sh'], ['echo 1 > README.md', 'true'], ['echo 1 > code.js; echo true > test/a.sh', 'true']] as const) {
      const t = await run([check], { before: [make(commands)] })
      results.push(newTests(t.history())?.result)
      t.runner.close()
      k!.store.close()
      k = undefined
    }
    expect(results).toEqual(['none', 'only_tests', undefined, 'unknown'])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 180_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('go on with the old code after Kiln restarts', async () => {
    const wait = 'test -f code.js || { echo x >> ../../begun; until test -f ../../go; do sleep 0.1; done; exit 1; }'
    const t = await run(['sh test/a.sh'], { before: [make(`echo 1 > code.js; echo '${wait}' > test/a.sh`)], idle: false })
    await until(() => existsSync(path.join(t.taskDir, 'begun')))
    t.runner.close()
    writeFileSync(path.join(t.taskDir, 'go'), '')
    const again = k!.newRunner()
    again.wake()
    await again.idle()
    again.close()
    expect(newTests(t.history())?.result).toBe('proven')
    expect(t.history().filter((entry) => entry.type === 'checks.started')).toHaveLength(1)
    expect(readFileSync(path.join(t.taskDir, 'begun'), 'utf8')).toBe('x\n')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('send the work back with the output, until they pass', async () => {
    const t = await run(['echo x >> ../../count; test $(wc -l < ../../count) -ge 2 || { echo "token ghp_0123456789abcdefghijklmnopqrstuvwxyz"; echo "expected 2"; exit 3; }', 'echo ok'])
    expect(t.task().state).toBe('waiting')
    expect(t.visits()).toEqual(['plan#1', 'plan#2'])
    const [first] = t.history().filter((entry) => entry.type === 'checks.finished')
    expect(first).toMatchObject({ results: [{ exitCode: 3, output: expect.stringContaining('expected 2') }, { exitCode: 0 }] })
    expect(JSON.stringify(t.history())).not.toContain('ghp_0123')
    const prompts = readdirSync(path.join(t.taskDir, 'visits')).map((name) => readFileSync(path.join(t.taskDir, 'visits', name), 'utf8'))
    const [second] = prompts.filter((text) => text.includes('Why this comes back to you'))
    expect(second).toContain('failed with exit code 3')
    expect(second).toContain('expected 2')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('stop the task as stuck when they fail in the same way, until you allow another round', async () => {
    const t = await run(['echo same; exit 1'])
    expect(t.task()).toMatchObject({ state: 'stuck', reason: expect.stringMatching(/exactly the same way after "plan" worked on it[^]*same/) })
    expect(t.visits()).toEqual(['plan#1', 'plan#2'])
    expect(t.runner.helpFor(t.task())).toMatchObject({ visit: 'plan#2', canAddRounds: true })
    t.runner.retry(t.id, { position: t.task().position, by: 'ann', rounds: 1, note: 'Try harder.' })
    await t.runner.idle()
    expect(t.visits()).toHaveLength(3)
    expect(t.task().state).toBe('stuck')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('stop it at the limit when every failure is new', async () => {
    const t = await run(['echo x >> ../../count; tr "\\n" y < ../../count; exit 1'])
    expect(t.task()).toMatchObject({ state: 'stuck', reason: expect.stringContaining('sent back 3 times, which is the limit') })
    expect(t.visits()).toHaveLength(4)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 180_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('count a setup that fails on the fresh copy, and start no check after it', async () => {
    const t = await run(['touch ../../never'], { before: [CHANGE, 'case $PWD in *checks*) echo "lock file is old"; exit 4;; esac'] })
    expect(t.history().find((entry) => entry.type === 'checks.finished')).toMatchObject({ results: [{ exitCode: 4, output: expect.stringContaining('lock file is old') }] })
    expect(existsSync(path.join(t.taskDir, 'never'))).toBe(false)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('may fail after a stage that says so, and never run outside the sandbox', async () => {
    const skipped = await run(['exit 1'], { stage: 'runChecks: false' })
    expect(skipped.task().state).toBe('waiting')
    expect(checksOf(skipped.history())).toEqual({})
    skipped.runner.close()
    const mock = await run(['touch ../../here'], { commandsHere: false })
    expect(mock.task().state).toBe('waiting')
    expect(existsSync(path.join(mock.taskDir, 'here'))).toBe(false)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('go on after Kiln restarts, and start over when they were cut off', async () => {
    const wait = 'echo x >> ../../begun; until test -f ../../go; do sleep 0.1; done'
    for (const isCutOff of [false, true]) {
      const t = await run([wait], { idle: false })
      await until(() => existsSync(path.join(t.taskDir, 'begun')))
      t.runner.close()
      writeFileSync(path.join(t.taskDir, 'go'), '')
      if (isCutOff) {
        const started = t.history().find((entry) => entry.type === 'checks.started')
        const runDir = path.join(t.taskDir, 'runs', started?.type === 'checks.started' ? started.runId : '')
        const journal = path.join(runDir, 'journal.jsonl')
        await until(() => readFileSync(journal, 'utf8').includes('run.finished'))
        // As it looks when the computer stopped before the end.
        writeFileSync(journal, readFileSync(journal, 'utf8').split('\n').filter((line) => !line.includes('run.finished') && !line.includes('step.finished')).join('\n') + '\n')
        rmSync(path.join(runDir, 'artifacts'), { recursive: true, force: true })
      }
      const again = k!.newRunner()
      again.wake()
      await again.idle()
      again.close()
      expect(t.task()).toMatchObject({ state: 'waiting', reason: 'Is this plan right?' })
      expect(t.visits()).toEqual(['plan#1'])
      expect(t.history().filter((entry) => entry.type === 'checks.started')).toHaveLength(isCutOff ? 2 : 1)
      k!.store.close()
      k = undefined
    }
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 120_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('show which command runs, from when and on which code, also after Kiln restarts', async () => {
    const wait = (name: string) => `touch ../../at-${name}; until test -f ../../go-${name}; do sleep 0.1; done`
    const script = `if test -f code.js; then ${wait('new')}; else ${wait('old')}; exit 1; fi`
    const change = `case $PWD in *checks*) ;; *) mkdir -p test; echo 1 > code.js; echo '${script}' > test/a.sh;; esac`
    const t = await run(['true', 'sh test/a.sh', 'echo last'], { before: [change], idle: false })
    const now = () => t.store.summary(t.task()).currentCheck
    const go = (name: string) => writeFileSync(path.join(t.taskDir, `go-${name}`), '')
    const isAt = (name: string) => until(() => existsSync(path.join(t.taskDir, `at-${name}`)) && now()?.command === 'sh test/a.sh')

    await isAt('new')
    const first = now()
    expect(first).toEqual({ visit: 'plan#1', command: 'sh test/a.sh', place: { number: 2, of: 3 }, startedAt: expect.any(String) })
    t.runner.close()
    t.store.setCurrentCheck(t.id, undefined)
    expect(now()).toBeUndefined()

    const again = k!.newRunner()
    again.wake()
    await until(() => now()?.command === 'sh test/a.sh')
    expect(now()).toEqual(first)
    go('new')
    await until(() => existsSync(path.join(t.taskDir, 'at-old')) && now()?.onOldCode === true && now()?.place?.number === 2)
    expect(now()).toMatchObject({ command: 'sh test/a.sh', place: { number: 2, of: 2 } })
    go('old')
    await again.idle()
    again.close()
    expect(now()).toBeUndefined()
    expect(checksOf(t.history())?.newTests?.result).toBe('proven')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('are done again without the stage when they could not be run', async () => {
    const killYak = `test -f ../../once || { touch ../../once; kill -9 $(head -1 ../../runs/\${PWD##*/checks.}/journal.jsonl | sed 's/.*"pid":\\([0-9]*\\).*/\\1/'); sleep 5; }`
    const t = await run([killYak])
    expect(t.task()).toMatchObject({ state: 'failed', reason: expect.stringContaining('ended before') })
    expect(t.runner.helpFor(t.task())).toEqual({ canRetry: true, hasNextAgent: true, canAddRounds: false })
    t.runner.retry(t.id, { position: t.task().position, by: 'ann' })
    await t.runner.idle()
    expect(t.task()).toMatchObject({ state: 'waiting', reason: 'Is this plan right?' })
    expect(t.visits()).toEqual(['plan#1'])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('stop with the task when you cancel it', async () => {
    const t = await run(['touch ../../begun; sleep 60'], { idle: false })
    await until(() => existsSync(path.join(t.taskDir, 'begun')))
    t.runner.cancel(t.id)
    await t.runner.idle()
    expect(t.task().state).toBe('cancelled')
    expect(readdirSync(path.join(t.taskDir, 'copies'))).toEqual([])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('go through the sandbox, each with a time limit', () => {
    const { steps } = checksWorkflow({ setup: ['npm ci'], checks: ['npm test'], sandbox: { allow: ['registry.npmjs.org'] } }) as { steps: { command: { run: string } }[] }
    expect(steps).toHaveLength(2)
    for (const { command } of steps) {
      expect(command).toMatchObject({ sandbox: 'microvm', allowedDomains: ['registry.npmjs.org'], failOn: 'never' })
      expect(command.run).toContain('timeout -k 10 1200')
    }
  })

  it('never look passed when none ran on the newest change', () => {
    const done = (visit: string, commit?: string) => ({ type: 'visit.finished', visit, output: {}, commit }) as HistoryEntry
    const checked = { type: 'checks.finished', visit: 'a#1', results: [{ command: 't', exitCode: 0, output: '' }] } as unknown as HistoryEntry
    expect(checksOf([done('plan#1')])).toBeUndefined()
    expect(checksOf([done('a#1', 'c1'), checked, done('b#1')])).toEqual({ results: [{ command: 't', exitCode: 0, output: '' }] })
    expect(checksOf([done('a#1', 'c1'), checked, done('b#1', 'c2')])).toEqual({})
  })
})
