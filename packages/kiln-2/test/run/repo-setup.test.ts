import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkpointsFor, sandboxFor } from '../../src/run/sandbox.js'
import { inOrder } from '../../src/run/visit.js'
import { copyExample } from '../factory/helpers.js'
import { setup } from './setup.js'

const REPOSITORY = '  - { owner: your-name, name: your-repo }'
const withNeeds = (needs: object) => {
  const factory = copyExample('simple')
  factory.replace('factory.yaml', REPOSITORY, `  - { owner: your-name, name: your-repo, x-kiln: ${JSON.stringify(needs)} }`)
  return factory
}

let k: ReturnType<typeof setup> | undefined
afterEach(() => {
  k?.runner.close()
  k?.store.close()
  k = undefined
})

async function run(needs: object, commandsHere = true) {
  k = setup({ plan: [{ steps: ['a'] }], build: ['Built.'] }, { commandsHere }, withNeeds(needs).root)
  const id = k.add()
  k.runner.wake()
  await k.runner.idle()
  const visitFiles = () => {
    const dir = path.join(k!.home, 'tasks', String(id), 'visits')
    return readdirSync(dir).map((name) => readFileSync(path.join(dir, name), 'utf8'))
  }
  return { k, id, visitFiles }
}

describe("a repository's needs", () => {
  it('are read from its entry, and mistakes are named with their line', () => {
    const needs = { checkpoint: 'with-node', allow: ['registry.npmjs.org'], setup: ['npm ci'], checks: ['npm test'] }
    expect(withNeeds(needs).load().repositories).toEqual([{ owner: 'your-name', name: 'your-repo', codeForge: undefined, ...needs }])
    expect(copyExample('simple').load().repositories[0]).not.toHaveProperty('setup')
    expect(withNeeds({ allow: ['*.npmjs.org'] }).problems()).toEqual([expect.stringMatching(/^factory\.yaml:5: repositories\[1\]\.x-kiln\.allow\[1\]/)])
    expect(withNeeds({ setups: ['npm ci'] }).problems()).toEqual([expect.stringMatching(/setups: isn't a known key/)])
    expect(withNeeds({ setup: [' '] }).problems()).toHaveLength(1)
  })

  it('stay apart from those of other repositories', () => {
    const [app, tool, plain] = [
      { owner: 'me', name: 'app', checkpoint: 'with-node', allow: ['registry.npmjs.org'] },
      { owner: 'me', name: 'tool', checkpoint: 'with-python', allow: ['pypi.org'] },
      { owner: 'me', name: 'plain' },
    ]
    const config = { allow: ['example.com'], checkpoint: 'mine' }
    expect(sandboxFor(app, config)).toEqual({ checkpoint: 'with-node', allow: ['example.com', 'registry.npmjs.org'] })
    expect(sandboxFor(tool, config)).toEqual({ checkpoint: 'with-python', allow: ['example.com', 'pypi.org'] })
    expect(sandboxFor(plain, config)).toEqual(config)
    expect(checkpointsFor([app, tool, plain])).toEqual(['with-node', 'with-python', 'kiln-agent'])
    expect(checkpointsFor([], config)).toEqual(['mine'])
  })
})

describe("a repository's setup", () => {
  it('runs once, before the first agent, and agents are told of it and of the checks', async () => {
    const { k, id, visitFiles } = await run({ setup: ['echo x >> ../setup.log', "node -e 'process.exit(0)'"], checks: ['npm test'] })
    expect(k.store.get(id)?.state).toBe('waiting')
    k.runner.answer(id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'ann' })
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('done')
    expect(readFileSync(path.join(k.worktree(id), '..', 'setup.log'), 'utf8')).toBe('x\n')
    const visits = visitFiles()
    expect(visits.filter((text) => text.includes('"id":"setup"'))).toHaveLength(1)
    for (const text of visits) {
      expect(text).toContain('Kiln already ran these commands')
      expect(text).toContain('npm test')
    }
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('that fails stops the stage before its agent, with the output, and can be tried again', async () => {
    const { k, id } = await run({ setup: ['echo first', 'echo "no such package" >&2; exit 7', 'touch never'] })
    const task = k.store.get(id)!
    expect(task).toMatchObject({ state: 'failed', reason: expect.stringMatching(/^plan: the repository's setup failed with exit code 7, so no agent was started\.[^]*first[^]*no such package/) })
    expect(existsSync(path.join(k.worktree(id), 'never'))).toBe(false)
    expect(k.store.history(id).some((entry) => entry.type === 'visit.finished')).toBe(false)

    k.runner.retry(id, { position: task.position, by: 'ann' })
    await k.runner.idle()
    expect(k.store.history(id).filter((entry) => entry.type === 'visit.failed')).toHaveLength(2)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('never runs outside the sandbox', async () => {
    const { k, id, visitFiles } = await run({ setup: ['touch here'] }, false)
    expect(k.store.get(id)?.state).toBe('waiting')
    expect(existsSync(path.join(k.worktree(id), 'here'))).toBe(false)
    expect(visitFiles().join()).not.toContain('"id":"setup"')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 60_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('keeps each command to itself', () => {
    const sh = (...commands: string[]) => {
      try {
        return { code: 0, out: execFileSync('sh', ['-c', inOrder(commands)], { encoding: 'utf8' }) }
      } catch (err) {
        const { status, stdout } = err as { status: number; stdout: string }
        return { code: status, out: stdout }
      }
    }
    expect(sh("echo 'it''s' # note", 'cd /; X=1', 'echo "$X.$PWD"')).toEqual({ code: 0, out: `$ echo 'it''s' # note\nits\n$ cd /; X=1\n$ echo "$X.$PWD"\n.${process.cwd()}\n` })
    expect(sh('false && true', 'echo next')).toEqual({ code: 1, out: '$ false && true\n' })
    expect(sh('printf "100%s\\n" %')).toEqual({ code: 0, out: '$ printf "100%s\\n" %\n100%\n' })
  })
})
