import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { GitHubApi } from '../../src/github.js'
import { createSources } from '../../src/sources/index.js'
import { Intake } from '../../src/sources/intake.js'
import { copyExample } from '../factory/helpers.js'
import type { FakeIssue, startFakeGitHub } from '../sources/fake-github.js'
import { REPO, setup, until } from './setup.js'

export const YAK = path.resolve(import.meta.dirname, '../../../yak/dist/index.js')

/** Files that a stage changes, by its name in the fixtures, such as `fix-2`. */
export type Changes = Record<string, Record<string, string>>

interface ExampleRun {
  /** The one to turn on. */
  automation: string
  issues: FakeIssue[]
  /** What the mock agent says in each stage. */
  answers: Record<string, unknown[]>
  changes?: Changes
  inRepo?: Record<string, string>
  /** Really run on this computer. Without them, none are. */
  checks?: string[]
}

/** The ticket-to-pr example with stand-ins for the skills that it imports, so nothing is fetched from GitHub. */
export function exampleWithoutSkills() {
  const factory = copyExample('ticket-to-pr')
  const repos: Record<string, string> = {}
  for (const file of readdirSync(factory.file('imports'))) {
    const text = readFileSync(factory.file(`imports/${file}`), 'utf8')
    const [, source = '', commit = ''] = /source: (.+)@([\da-f]{40})/.exec(text) ?? []
    const [, folder = ''] = /path: (.+)/.exec(text) ?? []
    const names = /include: \[(.+)\]/.exec(text)?.[1]?.split(', ') ?? []
    const dir = (repos[source] = mkdtempSync(path.join(tmpdir(), 'kiln2-skills-')))
    for (const name of names) {
      mkdirSync(path.join(dir, folder, name), { recursive: true })
      writeFileSync(path.join(dir, folder, name, 'SKILL.md'), `---\nname: ${name}\n---\n\nA stand-in.\n`)
    }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim()
    git('init', '--quiet')
    git('add', '-A')
    git('commit', '--quiet', '-m', 'start')
    factory.replace(`imports/${file}`, commit, git('rev-parse', 'HEAD'))
  }
  return { root: factory.root, repos, load: () => factory.load(({ repo }) => ({ dir: repos[repo]! })) }
}

/** Has the ticket-to-pr example take in these issues, and go on until it needs you or ends. */
export async function runExample(github: Awaited<ReturnType<typeof startFakeGitHub>>, { automation, issues, answers, changes = {}, inRepo = {}, checks }: ExampleRun) {
  const { root, repos } = exampleWithoutSkills()
  const k = setup(answers, {}, root)
  // `setup` leaves out an approval of the simple example.
  copyFileSync(path.join(root, 'factory.yaml'), path.join(k.factoryDir, 'factory.yaml'))
  const settings = path.join(k.factoryDir, 'automations', automation, 'automation.md')
  writeFileSync(settings, readFileSync(settings, 'utf8').replace('enabled: false\n', ''))
  if (checks) {
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('setup: [npm ci]', 'setup: ["true"]').replace('checks: [npm test]', `checks: ${JSON.stringify(checks)}`))
  }
  const save = (dir: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      writeFileSync(path.join(dir, name), text)
    }
  }
  save(k.repo, inRepo)
  for (const [stage, files] of Object.entries(changes)) save(path.join(k.repo, 'test', 'fixtures', stage), { 'files.json': JSON.stringify(files) })
  k.git('add', '-A')
  k.git('commit', '--quiet', '--allow-empty', '-m', 'more')
  github.host(REPO, k.repo)
  github.repos[REPO] = issues
  const api = new GitHubApi({ api: github.url, web: github.url, token: async () => github.token })
  const runner = k.newRunner({ github: api, repos: { [REPO]: `${github.url}/${REPO}.git`, ...repos }, commandsHere: checks !== undefined, command: [process.execPath, path.join(import.meta.dirname, 'changing-yak.mjs'), YAK] })
  const intake = new Intake({ store: k.store, runner, ...createSources({}, api) })
  // Its stand-in skills are fetched first.
  await until(() => {
    try {
      return runner.automations().length > 0
    } catch {
      return false
    }
  })
  await intake.check()
  runner.wake()
  await runner.idle()

  const task = () => k.store.byKey(`github:${REPO}#1`)!
  const history = () => k.store.history(task().id)
  return {
    k, runner, intake, task, history,
    visits: () => history().flatMap((entry) => (entry.type === 'visit.started' ? [entry.visit] : [])),
    refused: () => history().flatMap((entry) => (entry.type === 'visit.refused' ? [entry.reason] : [])),
    promptOf: (visit: string) => {
      const started = history().find((entry) => entry.type === 'visit.started' && entry.visit === visit)
      return readFileSync(path.join(k.home, 'tasks', String(task().id), 'visits', `${started?.type === 'visit.started' ? started.runId : ''}.json`), 'utf8').replaceAll('\\n', '\n')
    },
    answer: async (approval: string, given: 'approve' | 'revise', note?: string) => {
      runner.answer(task().id, { approval, answer: given, note, by: 'lawrence' })
      await runner.idle()
    },
    close: () => {
      intake.close()
      runner.close()
      k.runner.close()
      k.store.close()
    },
  }
}
