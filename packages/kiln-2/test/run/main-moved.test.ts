import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyExample } from '../factory/helpers.js'
import { setup } from './setup.js'

let k: ReturnType<typeof setup> | undefined
afterEach(() => {
  k?.runner.close()
  k?.store.close()
  k = undefined
})

/** The mock agent changes no files, so the repository's setup does it here, but not in the copies that Kiln checks. */
const inWorktree = (commands: string) => `case $PWD in *checks*) ;; *) ${commands};; esac`

/** Plan makes a change and waits for you. Meanwhile the main branch gets these files, and then you approve. */
async function run({ change = 'echo mine > made.txt', check = 'true', main = {}, commandsHere = true }: { change?: string; check?: string; main?: Record<string, string>; commandsHere?: boolean }) {
  const factory = copyExample('simple')
  const needs = JSON.stringify({ setup: [inWorktree(change)], checks: [check] })
  factory.replace('factory.yaml', '  - { owner: your-name, name: your-repo }', `  - { owner: your-name, name: your-repo, x-kiln: ${needs} }`)
  k = setup({ plan: [{ steps: ['a'] }], build: ['Built.'] }, { commandsHere }, factory.root)
  const { store, runner, repo, git } = k
  const id = k.add()
  runner.wake()
  await runner.idle()
  const before = store.get(id)!
  expect(before.state).toBe('waiting')
  for (const [name, text] of Object.entries(main)) writeFileSync(path.join(repo, name), text)
  if (Object.keys(main).length > 0) {
    git('add', '-A')
    git('commit', '--quiet', '-m', 'Meanwhile')
  }
  // Another one, because what was fetched a moment ago is taken as new enough.
  const news = await k.newRunner().mainNews(before)
  const approve = async (visit: string) => {
    runner.answer(id, { approval: `${visit}/plan_ok`, answer: 'approve', by: 'ann' })
    await runner.idle()
  }
  await approve('plan#1')
  const worktree = k.worktree(id)
  return {
    before, news, approve, runner,
    task: () => store.get(id)!,
    history: () => store.history(id),
    visits: () => store.history(id).flatMap((entry) => (entry.type === 'visit.started' ? [entry.visit] : [])),
    read: (name: string) => (existsSync(path.join(worktree, name)) ? readFileSync(path.join(worktree, name), 'utf8') : undefined),
    changed: async () => (await runner.changesOf(store.get(id)!)).files.map(({ name }) => name),
    git,
  }
}

describe('when you approve', () => {
  it('nothing extra runs while the main branch is where it was', async () => {
    const t = await run({})
    expect(t.news).toEqual({ branch: 'trunk', commits: 0, conflicts: [] })
    expect(t.task().state).toBe('done')
    expect(t.history().filter(({ type }) => type === 'main.unchanged')).toHaveLength(1)
    expect(t.history().filter(({ type }) => type === 'checks.finished')).toHaveLength(1)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('what is new is merged and checked, and the task goes on', async () => {
    const t = await run({ main: { 'other.txt': 'theirs\n' }, check: 'ls' })
    expect(t.news).toEqual({ branch: 'trunk', commits: 1, conflicts: [] })
    expect(t.task().state).toBe('done')
    expect(t.visits()).toEqual(['plan#1', 'build#1'])
    expect(t.history().findLast(({ type }) => type === 'checks.finished')).toMatchObject({ visit: 'plan#1/plan_ok', results: [{ output: expect.stringContaining('other.txt') }] })
    expect([t.read('other.txt'), t.read('made.txt')]).toEqual(['theirs\n', 'mine\n'])
    // The change is still only the task's own.
    expect(t.task().baseCommit).toBe(t.git('rev-parse', 'HEAD'))
    expect(await t.changed()).toEqual(['made.txt'])
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('work that fails its checks with it goes back, and you are asked again', async () => {
    const t = await run({ main: { 'bad.txt': 'x' }, check: 'test ! -f bad.txt', change: 'rm -f bad.txt; echo mine > made.txt' })
    expect(t.visits()).toEqual(['plan#1', 'plan#2'])
    expect(t.history().find((entry) => entry.type === 'visit.started' && entry.visit === 'plan#2')).toMatchObject({ because: expect.stringContaining('`trunk` changed while this waited') })
    expect(t.task()).toMatchObject({ state: 'waiting', reason: 'Is this plan right?' })
    await t.approve('plan#2')
    expect(t.task().state).toBe('done')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('work that conflicts with it goes back with the files that do', async () => {
    const t = await run({ main: { 'made.txt': 'theirs\n' }, change: 'if grep -q "<<<<<<<" made.txt; then echo both > made.txt; else echo mine > made.txt; fi' })
    expect(t.news).toEqual({ branch: 'trunk', commits: 1, conflicts: ['made.txt'] })
    expect(t.history().find(({ type }) => type === 'main.merged')).toMatchObject({ conflicts: ['made.txt'] })
    expect(t.visits()).toEqual(['plan#1', 'plan#2'])
    expect(t.task().state).toBe('waiting')
    expect(t.read('made.txt')).toBe('both\n')
    await t.approve('plan#2')
    expect(t.task().state).toBe('done')
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('no conflict is left for you to find', async () => {
    const t = await run({ main: { 'made.txt': 'theirs\n' }, change: 'test -f made.txt || echo mine > made.txt' })
    expect(t.task()).toMatchObject({ state: 'failed', reason: expect.stringContaining('"made.txt" still has conflict markers') })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf

  it('a task without changes simply starts from the newest', async () => {
    const t = await run({ main: { 'other.txt': 'theirs\n' }, commandsHere: false })
    expect(t.history().find(({ type }) => type === 'main.merged')).toMatchObject({ commit: t.git('rev-parse', 'HEAD') })
    expect(t.read('other.txt')).toBe('theirs\n')
    expect(t.task()).toMatchObject({ state: 'done', reason: 'No file was changed, so there is no pull request.' })
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  })
=======
  }, 90_000)
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
})
