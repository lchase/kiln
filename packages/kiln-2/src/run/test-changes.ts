import path from 'node:path'
import type { TestChanges, TestLine } from '../task.js'
import { SAFE_GIT } from './commit.js'

/*
 * What a change did to the tests, found in the text alone. That works for any language and runs nothing, but it can't
 * tell a fair change from a bad one. So it only points you to lines, and never refuses the work.
 */

/** Where most languages and tools keep tests. */
const TEST_FOLDER = /(^|\/)(tests?|__tests__|specs?|e2e|cypress)\//i
const TEST_NAME = /([._-](test|spec|cy)s?\.[^./]+|(^|\/)test_[^/]*\.py|(Tests?|Spec|IT)\.(java|kt|kts|cs|swift|php|scala|groovy))$/
/** Rust keeps tests beside the code. */
const MIXED = /\.rs$/
const SNAPSHOT = /\.snap$|(^|\/)__snapshots__\//

const DECLARES = [
  /(?<![\w.$])[xf]?(it|test|describe|context|specify|scenario)(\.\w+)*\s*[(`]/,
  /^\s*[xf]?(it|test|describe|context|specify|scenario)\s+['"]/,
  /^\s*(async\s+)?def\s+test/,
  /\bfunc\s+(test|Test|Fuzz)/,
  /\bfunction\s+test/,
  /@(Test|ParameterizedTest|RepeatedTest)\b/,
  /\[(Fact|Theory|Test|TestCase|TestMethod)\b/,
  /#\[(\w+::)*test\b/,
]
const ASSERTS = /(?<![\w$])(expect\w*\s*[(.]|assert\w*\b|Assert\w*\b|XCTAssert\w*|verify\s*\(|require\.\w+\()|\.should\b|\bt\.(Error|Fatal|Fail)/
const SKIPS = [
  /(?<![\w$])(it|test|describe|context|suite)(\.\w+)*\.(skip|skipIf|only|todo|fixme)\b/,
  /(?<![\w.$])[xf](it|test|describe|context|specify|scenario)\s*[('"\s]/,
  /@?pytest\.(mark\.)?(skip|skipif|xfail)\b|@(unittest\.)?(skip|skipIf|skipUnless|expectedFailure)\b|\bself\.skipTest\(/,
  /\bt\.Skip(f|Now)?\(/,
  /@(Disabled|Ignore)\b|#\[ignore\b|\bXCTSkip\b|markTest(Skipped|Incomplete)\(/,
  /\[(Fact|Theory)\(.*\bSkip\s*=|\[Ignore\b/,
]
const COMMENT = /^\s*(\/\/|\/?\*|#(?!\[)|--)/

/** Files that decide what is checked, and how strictly. */
const CHECK_FILES = [
  /(^|\/)(vite|vitest|jest|playwright|cypress|karma|ava|eslint|biome|prettier)(\.\w+)*\.(config|workspace|setup)\.[^/]+$/,
  /(^|\/)(\.eslintrc|\.eslintignore|\.prettierrc|\.mocharc|biome\.jsonc?|tsconfig)[^/]*$/,
  /(^|\/)(pytest\.ini|tox\.ini|noxfile\.py|conftest\.py|setup\.cfg|mypy\.ini|ruff\.toml|\.flake8|\.coveragerc|pyproject\.toml|phpunit\.xml(\.dist)?|\.rspec|\.golangci\.ya?ml)$/,
  /(^|\/)(Makefile|Justfile|Taskfile\.ya?ml|Rakefile|turbo\.json|nx\.json)$/i,
  /^(\.github\/(workflows|actions)|\.circleci|\.buildkite|\.husky)\//,
  /^(\.gitlab-ci\.yml|Jenkinsfile|azure-pipelines\.yml|bitbucket-pipelines\.yml|\.travis\.yml|codecov\.ya?ml|\.pre-commit-config\.yaml)$/,
]
/** The parts of a package.json that do. The rest of it changes for many good reasons. */
const PACKAGE_KEYS = ['scripts', 'jest', 'vitest', 'mocha', 'ava', 'nyc', 'c8', 'eslintConfig', 'lint-staged', 'husky']

const MAX_LINES = 100
const MAX_TEXT = 200

export const isMixedFile = (name: string) => MIXED.test(name)
export const isSnapshot = (name: string) => SNAPSHOT.test(name)
/** A file that holds tests by its own name, and not only by its folder, where helpers are too. */
export const isNamedTest = (name: string) => TEST_NAME.test(name) && !SNAPSHOT.test(name)
export const isCheckFile = (name: string) => CHECK_FILES.some((pattern) => pattern.test(name))
export const isTestFile = (name: string) => TEST_FOLDER.test(name) || TEST_NAME.test(name) || MIXED.test(name) || SNAPSHOT.test(name)
const isTestLine = (text: string) => !COMMENT.test(text) && (ASSERTS.test(text) || DECLARES.some((pattern) => pattern.test(text)))
const isSkip = (text: string) => !COMMENT.test(text) && SKIPS.some((pattern) => pattern.test(text))

/** One file of a change. `before` is its old name, and missing when the file is new. `after` is missing when it is gone. */
export interface ChangedFile {
  before?: string
  after?: string
  /** Git's lines, without any context around them. */
  diff: string
}

/** What happened to the tests, in the files that `isTestFile` picks. Undefined when there is nothing to look at. */
export function findTestChanges(files: ChangedFile[], checkFiles: string[] = []): TestChanges | undefined {
  const lines = files.map((file) => ({ file, ...readDiff(file.diff) }))
  // What only moved, also to another file, is still there.
  const added = countOf(lines.filter(({ file }) => file.after !== undefined && isTestFile(file.after)).flatMap((each) => each.added).map(({ text }) => keyOf(text)))
  const skippedBefore = countOf(lines.flatMap((each) => each.removed).filter(({ text }) => isSkip(text)).map(({ text }) => keyOf(text)))

  const removed: TestLine[] = []
  const skipped: TestLine[] = []
  for (const { file, ...changed } of lines) {
    const { before, after } = file
    if (before !== undefined && isTestFile(before)) {
      if (SNAPSHOT.test(before)) {
        if (changed.removed.length > 0) removed.push({ file: before })
      } else {
        const gone = changed.removed.filter(({ text }) => isTestLine(text)).filter(({ text }) => !take(added, keyOf(text)))
        removed.push(...gone.map(({ line, text }) => ({ file: before, line, text: shorten(text) })))
      }
    }
    if (after !== undefined && isTestFile(after)) {
      const off = changed.added.filter(({ text }) => isSkip(text)).filter(({ text }) => !take(skippedBefore, keyOf(text)))
      skipped.push(...off.map(({ line, text }) => ({ file: after, line, text: shorten(text) })))
    }
  }
  if (removed.length + skipped.length + checkFiles.length === 0) return undefined
  const isCut = removed.length > MAX_LINES || skipped.length > MAX_LINES
  return { removed: removed.slice(0, MAX_LINES), skipped: skipped.slice(0, MAX_LINES), checkFiles, ...(isCut ? { isCut } : {}) }
}

/** Compares two commits. `commands` are the repository's own, so a script that they start counts too. */
export async function testChanges(git: (args: string[]) => Promise<string>, base: string, commit: string, commands: string[] = []): Promise<TestChanges | undefined> {
  // No file in the repository may hide its changes or start a program.
  const diff = (...args: string[]) => git([...SAFE_GIT.args, 'diff', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', ...args])
  const words = new Set(commands.flatMap((command) => command.split(/[\s;&|'"]+/)).map((word) => path.posix.normalize(word)))

  const parts = (await diff('--name-status', '--find-renames', '-z', base, commit, '--')).split('\0')
  const files: ChangedFile[] = []
  const checkFiles: string[] = []
  while (parts.length > 1) {
    const status = parts.shift()!
    const isMoved = /^[RC]/.test(status)
    const first = parts.shift()!
    const second = isMoved ? parts.shift()! : first
    const before = status === 'A' || status.startsWith('C') ? undefined : first
    const after = status === 'D' ? undefined : second
    const names = [before, after].filter((name) => name !== undefined)
    const alone = (name: string) => diff('--unified=0', '--no-renames', base, commit, '--', `:(top,literal)${name}`)
    if (isMoved && before !== undefined && after !== undefined) {
      if (isTestFile(before) && isTestFile(after)) files.push({ before, after, diff: await diff('--unified=0', `${base}:${before}`, `${commit}:${after}`) })
      // Under a name that no test has, nothing runs it any more.
      else if (isTestFile(before)) files.push({ before, diff: await alone(before) })
      else if (isTestFile(after)) files.push({ after, diff: await alone(after) })
    } else if (isTestFile(second)) files.push({ before, after, diff: await alone(second) })
    const decides = names.some((name) => (words.has(name) && !isTestFile(name)) || isCheckFile(name))
    if (decides || (path.posix.basename(second) === 'package.json' && (await changesScripts(git, before && `${base}:${before}`, after && `${commit}:${after}`)))) checkFiles.push(second)
  }
  return findTestChanges(files, checkFiles)
}

async function changesScripts(git: (args: string[]) => Promise<string>, before?: string, after?: string): Promise<boolean> {
  const read = async (place?: string) => {
    const all = place === undefined ? {} : (JSON.parse(await git(['cat-file', 'blob', place])) as Record<string, unknown>)
    return JSON.stringify(PACKAGE_KEYS.map((key) => all[key]))
  }
  try {
    return (await read(before)) !== (await read(after))
  } catch {
    // It can't be read, so you had better look.
    return true
  }
}

interface Line {
  line: number
  text: string
}

function readDiff(diff: string): { removed: Line[]; added: Line[] } {
  const removed: Line[] = []
  const added: Line[] = []
  let [old, now] = [0, 0]
  let isInside = false
  for (const text of diff.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      ;[old, now, isInside] = [Number(hunk[1]), Number(hunk[2]), true]
    } else if (isInside && text.startsWith('-')) removed.push({ line: old++, text: text.slice(1) })
    else if (isInside && text.startsWith('+')) added.push({ line: now++, text: text.slice(1) })
  }
  return { removed, added }
}

/** The same for a line that was only laid out anew, or whose test was switched off or on. */
const keyOf = (text: string) =>
  text
    .replace(/\.(skip|only|todo|fixme)\b/, '')
    .replace(/^(\s*)[xf](?=(it|test|describe|context|specify|scenario)\b)/, '$1')
    .replace(/\s+/g, '')
    .replace(/[,;{]+$/, '')

function countOf(keys: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return counts
}

function take(counts: Map<string, number>, key: string): boolean {
  const left = counts.get(key) ?? 0
  if (left === 0) return false
  counts.set(key, left - 1)
  return true
}

function shorten(text: string): string {
  const line = text.trim()
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}…` : line
}
