import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isCheckFile, isMixedFile, isTestFile } from './test-changes.js'

/** Where Sonar is told what to look at. */
const SONAR_FILE = /(^|\/)(\.?sonar[\w-]*\.(properties|json|ya?ml|xml)|\.sonarcloud\.properties|\.sonarlint\/.*|SonarQube\.Analysis\.xml)$/i

/** What tells a tool to say nothing about a line, a file or a rule. */
const SILENCES = [
  /\bNOSONAR\b/i,
  /@(?:file:)?Suppress(?:Warnings|Lint|FBWarnings)?\b/,
  /\bSuppressMessage\b/,
  /\b(?:eslint|tslint|stylelint|rubocop|pylint|swiftlint|phpcs)\s*:?\s*[-:]?\s*(?:disable|ignore)/i,
  /#pragma\s+warning\s+disable/,
  /\bnoqa\b/i,
  /\bnolint\b/i,
  /@ts-(?:ignore|nocheck|expect-error)\b/,
  /\bbiome-ignore\b/,
  /#!?\[allow\(/,
  /\bsonar\.\w[\w.]*/,
]

/** What Kiln finds in a change that is meant to change no behavior, and to fix what a tool found. In words for its agent. */
export async function unfairChanges(names: string[], worktree: string, before: (name: string) => Promise<string>): Promise<string[]> {
  const wrong: string[] = []
  for (const name of names) {
    // Rust has tests and code in one file, so there only you can tell.
    if (isTestFile(name) && !isMixedFile(name)) wrong.push(`You changed ${name}, which belongs to the tests. The same tests have to pass before and after, so put it back.`)
    else if (SONAR_FILE.test(name) || isCheckFile(name)) wrong.push(`You changed ${name}, which decides what is checked. That fixes nothing, so put it back.`)
    else {
      const added = silencesIn(read(path.join(worktree, name))) - silencesIn(await before(name).catch(() => ''))
      if (added > 0) wrong.push(`${name} now tells a tool to ignore something, for example with NOSONAR or a disabled rule. That fixes nothing. Fix the code, or say that the issue isn't worth a change.`)
    }
  }
  return wrong
}

const silencesIn = (text: string) => text.split('\n').filter((line) => SILENCES.some((pattern) => pattern.test(line))).length

/** Empty for a file that is gone, or a link. */
function read(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
