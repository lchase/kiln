import { spawn, type ChildProcess } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { kilnHome } from '../src/settings.js'

const CLI = path.join(import.meta.dirname, '..', 'src', 'cli.ts')
const TSX = import.meta.resolve('tsx')

describe('kilnHome', () => {
  it('is ~/.kiln2 unless KILN2_HOME is set', () => {
    expect(kilnHome({})).toBe(path.join(homedir(), '.kiln2'))
    expect(kilnHome({ KILN2_HOME: '/data/kiln' })).toBe('/data/kiln')
  })
})

describe('kiln2', () => {
  let home: string
  let child: ChildProcess | undefined

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'kiln2-cli-'))
  })
  afterEach(() => {
    child?.kill('SIGKILL')
  })

  const run = (...args: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, KILN_HOME: path.join(home, '.kiln') }
    delete env.KILN2_HOME
    const proc = spawn(process.execPath, ['--import', TSX, CLI, ...args], { env })
    child = proc
    let output = ''
    proc.stdout.on('data', (chunk) => (output += chunk))
    proc.stderr.on('data', (chunk) => (output += chunk))
    const exited = new Promise<number | null>((resolve) => proc.once('close', resolve))
    const running = new Promise<string>((resolve, reject) => {
      proc.stdout.on('data', () => {
        const url = /http:\/\/\S+/.exec(output)?.[0]
        if (url) resolve(url)
      })
      void exited.then(() => reject(new Error(output)))
    })
    running.catch(() => {})
    return { running, exited, output: () => output, stop: () => proc.kill('SIGTERM') }
  }

  it('says what this computer needs before agents can run in the sandbox', async () => {
    const setup = run('setup')
    expect(await setup.exited).toBe(1)
    // On a Mac it can name other things, which its own tests cover.
    if (process.platform !== 'darwin') expect(setup.output()).toContain('needs a Mac with Apple Silicon')
  })

  it("keeps its data in ~/.kiln2 and leaves today's ~/.kiln alone", async () => {
    const oldHome = path.join(home, '.kiln')
    await mkdir(oldHome)
    await writeFile(path.join(oldHome, 'kiln.config.json'), 'not json, so reading it would fail')
    const before = await stat(oldHome)
    await chmod(oldHome, 0o000)

    const kiln = run('serve', '--port', '0')
    expect((await fetch(await kiln.running)).status).not.toBe(404)
    kiln.stop()
    expect(await kiln.exited).toBe(0)

    await chmod(oldHome, before.mode)
    expect((await readdir(home)).sort()).toEqual(['.kiln', '.kiln2'])
    expect(await readdir(oldHome)).toEqual(['kiln.config.json'])
    expect((await stat(oldHome)).mtimeMs).toBe(before.mtimeMs)
  })

  it('refuses to share its data with a second Kiln, on any port', async () => {
    const first = run('serve', '--port', '0')
    await first.running
    const second = run('serve', '--port', '0')
    expect(await second.exited).toBe(1)
    expect(second.output()).toContain('already running with its data in')
    first.stop()
    expect(await first.exited).toBe(0)
  })

  it('explains a bad port and an unknown command', async () => {
    const badPort = run('serve', '--port', '99999')
    expect(await badPort.exited).toBe(1)
    expect(badPort.output()).toContain('--port must be a number')

    const unknown = run('tick')
    expect(await unknown.exited).toBe(1)
    expect(unknown.output()).toContain('Usage: kiln2 serve')
  })

  it('adds a markdown file to the Kiln that is running', async () => {
    const file = path.join(home, '01-greeting.md')
    await writeFile(file, '# Add a greeting\n\n## Blocked by\n\nNone (can start immediately)\n')
    const alone = run('add', file, '--port', '1')
    expect(await alone.exited).toBe(1)
    expect(alone.output()).toContain('Start it with: kiln2 serve')

    await mkdir(path.join(home, '.kiln2'))
    const factory = path.join(import.meta.dirname, '..', 'examples', 'simple')
    await writeFile(path.join(home, '.kiln2', 'config.json'), JSON.stringify({ factory, adapter: 'mock' }))
    const kiln = run('serve', '--port', '0')
    const port = new URL(await kiln.running).port
    const added = run('add', file, '--port', port)
    expect(await added.exited).toBe(0)
    expect(added.output()).toContain(`Added task 1: Add a greeting\nhttp://127.0.0.1:${port}/tasks/1\n`)
    const elsewhere = run('add', 'https://github.com/other/one/pull/1', '--port', port)
    expect(await elsewhere.exited).toBe(1)
    expect(elsewhere.output()).toContain("The factory doesn't list the repository other/one")

    const again = run('add', file, '--port', port, '--repo', 'your-name/your-repo')
    expect(await again.exited).toBe(0)
    expect(again.output()).toContain('already task 1')

    const issues = path.join(home, 'greetings', 'issues')
    await mkdir(issues, { recursive: true })
    await writeFile(path.join(home, 'greetings', 'spec.md'), '# More greetings')
    await writeFile(path.join(issues, '01-hello.md'), '# Say hello\n\nBlocked by: 02')
    await writeFile(path.join(issues, '02-names.md'), '# Ask for a name\n\nBlocked by: None')
    const plan = run('add', path.join(home, 'greetings'), '--port', port)
    expect(await plan.exited).toBe(0)
    expect(plan.output()).toContain(`Added plan 1: More greetings\nTickets: 2. Nothing starts before you approve the plan.\nLeft out, because they aren't tickets: spec.md\nhttp://127.0.0.1:${port}/plans/1\n`)
    const inside = run('add', issues, '--port', port)
    expect(await inside.exited).toBe(0)
    expect(inside.output()).toContain('Plan 1 now has what the files say: Greetings')
    await writeFile(path.join(issues, '02-names.md'), '# Ask for a name')
    const unclear = run('add', issues, '--port', port)
    expect(await unclear.exited).toBe(0)
    expect(unclear.output()).toContain("The order isn't clear yet:\n- 02-names.md: It doesn't say what it waits for.\n")
    kiln.stop()
    expect(await kiln.exited).toBe(0)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('checks a factory folder', async () => {
    const examples = path.join(import.meta.dirname, '..', 'examples')
    const good = run('check', path.join(examples, 'delivery'))
    expect(await good.exited).toBe(0)
    expect(good.output()).toContain('reviews (led by review-lead, all at once)')

    const bad = run('check', home)
    expect(await bad.exited).toBe(1)
    expect(bad.output()).toContain('factory.yaml: is missing')
  })
})
