import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { approvePlan } from '../../src/run/plans.js'
import { addTicketFolder } from '../../src/sources/folder.js'
import { REPO, setup } from './setup.js'

const OTHER = 'your-name/web'
const file = (name: string, text: string) => ({ name, text })
let k: ReturnType<typeof setup>
let other: ReturnType<typeof setup>
afterEach(() => {
  for (const each of [k, other]) {
    each.runner.close()
    each.store.close()
  }
})

/** Two repositories, and a plan with these tickets. */
function start(...files: ReturnType<typeof file>[]) {
  k = setup({ plan: [{ steps: ['Do it'] }] })
  other = setup()
  const factory = path.join(k.factoryDir, 'factory.yaml')
  writeFileSync(factory, readFileSync(factory, 'utf8').replace(/^( *)(- .*your-repo.*)$/m, (_, space: string, line: string) => `${space}${line}\n${space}${line.replace('your-repo', 'web')}`))
  k.runner.close()
  k.runner = k.newRunner({ repos: { [REPO]: k.repo, [OTHER]: other.repo } })
  const { plan } = addTicketFolder(REPO, { name: 'x', files }, k.store, { repositories: [REPO, OTHER] })
  approvePlan(1, { seen: plan.updatedAt, by: 'lawrence' }, k)
}
const prompts = (id: number) => {
  const visits = path.join(k.home, 'tasks', String(id), 'visits')
  return readdirSync(visits).map((name) => readFileSync(path.join(visits, name), 'utf8')).join('\n')
}
const readable = (id: number) => k.store.history(id).flatMap((entry) => (entry.type === 'repo.readable' ? [entry] : []))

it('lets an agent read the other repositories of its plan, as they are when its task begins', async () => {
  start(file('01-a.md', '# A\n\nBlocked by: none'), file('02-b.md', '# B\n\nRepo: web\nBlocked by: 01'))
  await k.runner.idle()
  const { id } = k.store.list()[0]!
  const commit = other.git('rev-parse', 'HEAD')
  expect(readable(id)).toMatchObject([{ repo: OTHER, commit }])
  const dir = path.join(k.home, 'tasks', String(id), 'reading', OTHER)
  expect(existsSync(path.join(dir, 'README.md'))).toBe(true)
  expect(prompts(id)).toContain(`- ${OTHER} at ${commit.slice(0, 7)}: \`${dir}\``)

  // The next stages see the same, also when the folder is gone and the repository went on.
  writeFileSync(path.join(other.repo, 'new.md'), 'x')
  other.git('add', '-A')
  other.git('commit', '--quiet', '-m', 'more')
  rmSync(dir, { recursive: true })
  k.store.record(id, { state: 'queued' })
  k.runner.wake()
  await k.runner.idle()
  expect(readable(id)).toHaveLength(1)
  expect(execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(commit)
})

it('shows no other repository to a task whose plan has one', async () => {
  start(file('01-a.md', '# A\n\nBlocked by: none'))
  await k.runner.idle()
  const { id } = k.store.list()[0]!
  expect(k.store.get(id)?.state).toBe('waiting')
  expect(readable(id)).toEqual([])
  expect(prompts(id)).not.toContain('Other repositories')
})
