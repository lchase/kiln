import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRedactor } from '../../src/redact.js'
import { TaskRunner, type RunnerOptions } from '../../src/run/runner.js'
import { TaskStore } from '../../src/store.js'
import { EXAMPLES } from '../factory/helpers.js'

export const FAKE_YAK: [string, ...string[]] = [process.execPath, path.join(import.meta.dirname, 'fake-yak.mjs')]
export const REPO = 'your-name/your-repo'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

/** What a stage's output is called, where it isn't the stage's own name. */
const OUTPUTS: Record<string, string> = { test: 'tests', check_ticket: 'ticket', reproduce: 'bug', investigate: 'report', judge: 'verdict', foreman: 'next_stage', vulnerability: 'assessment', second_look: 'assessment', announce: 'announcement', code_smells: 'decisions', leave: 'decisions', same_behavior: 'behavior' }

/** Kiln with its own home, a factory (the simple example), and a throwaway repository. `answers` is what the mock agent
 * gives for each stage, one after the other when it is told that one is wrong. `test-2` is for `test` from its second round on. */
export function setup(answers: Record<string, unknown[]> = {}, options: Partial<RunnerOptions> = {}, factory = path.join(EXAMPLES, 'simple')) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-run-'))
  const home = path.join(dir, 'home')
  const factoryDir = path.join(dir, 'factory')
  const repo = path.join(dir, 'repo')
  mkdirSync(home)
  cpSync(factory, factoryDir, { recursive: true })
  const factoryFile = path.join(factoryDir, 'factory.yaml')
  // Most tests are about what comes before the pull request, so the simple example asks only about the plan.
  writeFileSync(factoryFile, readFileSync(factoryFile, 'utf8').replace(/ {6}gates:\n {8}ship:\n(?: {10}.*\n)+/, ''))

  mkdirSync(repo)
  git(repo, 'init', '--quiet', '--initial-branch=trunk')
  writeFileSync(path.join(repo, 'README.md'), 'A throwaway repository.\n')
  for (const [stage, outputs] of Object.entries(answers)) {
    const fixtures = path.join(repo, 'test', 'fixtures', stage)
    mkdirSync(fixtures, { recursive: true })
    const name = typeof outputs[0] === 'string' ? 'text' : (OUTPUTS[stage.replace(/-\d+$/, '')] ?? stage.replace(/-\d+$/, ''))
    // A question, or several outputs at once, already have their names.
    const isWhole = (output: unknown) => typeof output === 'object' && output !== null && ('question' in output || 'change' in output || 'recheck' in output || 'repair' in output || 'tidied' in output)
    const responses = outputs.map((output) => ({ output: isWhole(output) ? output : { [name]: output }, tokens: { input: 10, output: 5 } }))
    writeFileSync(path.join(fixtures, 'work.json'), JSON.stringify(responses))
  }
  git(repo, 'add', '-A')
  git(repo, 'commit', '--quiet', '-m', 'start')

  const store = new TaskStore(path.join(home, 'kiln.db'), createRedactor({}))
  const newRunner = (more: Partial<RunnerOptions> = {}) =>
    new TaskRunner({ store, home, factoryDir, repos: { [REPO]: repo }, adapter: 'mock', ...options, ...more })
  let count = 0
  return {
    home,
    repo,
    factoryDir,
    store,
    newRunner,
    runner: newRunner(),
    git: (...args: string[]) => git(repo, ...args),
    add: (title = 'Fix export') => {
      count += 1
      return store.add({ source: 'manual', dedupeKey: `t${count}`, repo: REPO, title, text: 'Use {{ braces }}.', workflow: 'Simple' })
        .task.id
    },
    worktree: (id: number) => path.join(home, 'tasks', String(id), 'worktree'),
    /** Removes the approval, so the workflow runs to its end. */
    withoutApproval: () => {
      const text = readFileSync(factoryFile, 'utf8')
      writeFileSync(factoryFile, text.replace(/ {6}gates:\n(?: {8}.*\n)+/, ''))
    },
  }
}

<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
export async function until(check: () => boolean, ms = 120_000): Promise<void> {
=======
export async function until(check: () => boolean, ms = 30_000): Promise<void> {
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('waited too long')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
