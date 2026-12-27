import type { CheckResult, NewTests } from '../task.js'
import { SAFE_GIT } from './commit.js'
import { isCheckFile, isMixedFile, isNamedTest, isSnapshot, isTestFile } from './test-changes.js'

/*
 * A new test shows something only when it fails without the change. So Kiln runs the tests once more, on the task's
 * newest files with only the code put back as it was. They pass with the change, so a failure there comes from the code.
 */

/** These stay as they are now, so that the tests can still be installed and started. */
const PACKAGES = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|bun\.lockb?|deno\.jsonc?|requirements[^/]*\.txt|Pipfile(\.lock)?|poetry\.lock|uv\.lock|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|(build|settings)\.gradle(\.kts)?|[^/]+\.(csproj|sln))$/
const DOCS = /\.(md|mdx|rst|adoc|txt)$|(^|\/)(LICENSE|NOTICE)$/

const RUNS_TESTS = /test|spec|jest|mocha|tox\b|playwright|cypress|\bverify\b/i
const ONLY_READS = /lint|type-?check|\btsc\b|format/i
export const runsTests = (command: string) => RUNS_TESTS.test(command) && !ONLY_READS.test(command)

/** What it takes to try the tests on the old code. */
export interface OldCode {
  /** Files that the task made, which weren't there before. */
  added: string[]
  /** Files that it changed or deleted. */
  changed: string[]
  /** The files with tests that it added or changed. */
  tests: string[]
  /** It also changed other files that stay as they are now, such as a helper for tests, a snapshot or a package. On the old
   * code, tests that the task never touched can fail because of those. */
  keepsOthers: boolean
}

type Git = (args: string[]) => Promise<string>

/** Sorts what the task did into tests and code. Gives the result right away when there is nothing to try, and undefined
 * when the task changed neither. */
export async function findOldCode(git: Git, base: string, commit: string): Promise<OldCode | NewTests | undefined> {
  const diff = (...args: string[]) => git([...SAFE_GIT.args, 'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '-z', ...args, base, commit, '--'])
  const old: OldCode = { added: [], changed: [], tests: [], keepsOthers: false }
  const parts = (await diff('--name-status', '--no-renames')).split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [status, name] = [parts[i]!, parts[i + 1]!]
    // A Rust file can hold both, and then its tests can't be tried without its code.
    if ((isTestFile(name) && !isMixedFile(name)) || isCheckFile(name) || PACKAGES.test(name) || DOCS.test(name)) {
      if (!isNamedTest(name)) old.keepsOthers ||= !DOCS.test(name) || isTestFile(name)
      else if (status !== 'D') old.tests.push(name)
      continue
    }
    ;(status === 'A' ? old.added : old.changed).push(name)
  }
  const hasCode = old.added.length + old.changed.length > 0
  const hasTests = hasNewTests(await diff('--numstat', '--find-renames'))
  if (!hasTests) return hasCode ? { result: 'none' } : undefined
  return hasCode ? old : { result: 'only_tests' }
}

/** Whether a test file got new lines. One that only moved has none. */
function hasNewTests(numstat: string): boolean {
  const parts = numstat.split('\0')
  while (parts.length > 1) {
    const [added = '', , name = ''] = parts.shift()!.split('\t')
    // Moved: the old and the new name follow.
    const current = name === '' ? parts.splice(0, 2)[1]! : name
    if (Number(added) > 0 && isTestFile(current) && !isMixedFile(current) && !isSnapshot(current)) return true
  }
  return false
}

/** Puts the code back in a fresh copy of the newest commit, which nothing has run in yet. */
export async function putBack(git: Git, base: string, { added, changed }: OldCode): Promise<void> {
  const run = async (names: string[], ...args: string[]) => {
    for (let i = 0; i < names.length; i += 200) await git([...SAFE_GIT.args, '--literal-pathspecs', ...args, '--', ...names.slice(i, i + 200)])
  }
  await run(added, 'rm', '--quiet', '--force')
  await run(changed, 'checkout', '--quiet', base)
}

/** What `sh` ends with when it can't start a command. */
const NOT_STARTED = [126, 127]

/** `results` are from the old code, where all of these commands passed on the new one. */
export function judge(results: CheckResult[], setup: string[] = []): NewTests {
  if (setup.length > 0 && results.length === 1 && results[0]!.command === setup.join('; ')) {
    return { result: 'unknown', reason: "The repository's setup fails without the change.", results }
  }
  const tests = results.filter(({ command }) => runsTests(command))
  if (tests.some(({ exitCode }) => exitCode !== 0 && !NOT_STARTED.includes(exitCode))) return { result: 'proven', results: tests }
  if (tests.some(({ exitCode }) => exitCode !== 0)) return { result: 'unknown', reason: "The tests can't be started without the change.", results: tests }
  return { result: 'unproven', results: tests }
}
