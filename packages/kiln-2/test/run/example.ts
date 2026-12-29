import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { copyExample } from '../factory/helpers.js'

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
