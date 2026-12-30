import type { ChangedFile, FileDiff } from '../task.js'
import { SAFE_GIT } from './commit.js'
import { isTestFile } from './test-changes.js'

type Git = (args: string[]) => Promise<string>

/** More than this of one file helps nobody on a page. */
const MAX_DIFF = 400_000

// No file in the repository may hide its changes or start a program.
export const DIFF = [...SAFE_GIT.args, 'diff', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', '--ignore-submodules=all']
const STATUS: Record<string, ChangedFile['status']> = { A: 'added', D: 'deleted', R: 'renamed' }

/** Every file that differs between two commits, the code first and then its tests. */
export async function changedFilesBetween(git: Git, base: string, commit: string): Promise<ChangedFile[]> {
  const list = async (how: string) => (await git([...DIFF, how, '--find-renames', '-z', base, commit, '--'])).split('\0')
  const counts = new Map<string, { added: number; removed: number; isBinary?: true }>()
  const numbers = await list('--numstat')
  while (numbers.length > 1) {
    const [added = '', removed = '', name = ''] = numbers.shift()!.split('\t')
    // Moved: the old and the new name follow.
    const current = name === '' ? numbers.splice(0, 2)[1]! : name
    counts.set(current, { added: Number(added) || 0, removed: Number(removed) || 0, ...(added === '-' ? { isBinary: true as const } : {}) })
  }
  const files: ChangedFile[] = []
  const names = await list('--name-status')
  while (names.length > 1) {
    const status = STATUS[names.shift()!.charAt(0)] ?? 'changed'
    const first = names.shift()!
    const name = status === 'renamed' ? names.shift()! : first
    const file: ChangedFile = { name, before: status === 'renamed' ? first : undefined, status, isTest: isTestFile(name) && !name.endsWith('.rs'), ...(counts.get(name) ?? { added: 0, removed: 0 }) }
    // The repository can call any file binary, which would hide what changed in it. So its lines are what counts.
    if (counts.get(name)?.isBinary) {
      const text = await linesIn(git, base, commit, file).catch(() => undefined)
      if (text !== undefined) {
        delete file.isBinary
        file.added = text.match(/^\+/gm)?.length ?? 0
        file.removed = text.match(/^-/gm)?.length ?? 0
      }
    }
    files.push(file)
  }
  return files.sort((a, b) => Number(a.isTest) - Number(b.isTest) || a.name.localeCompare(b.name))
}

/** First and last. */
export type LineRange = [number, number]

/** The lines of each changed file, as it is after the change, that GitHub shows in the diff and lets anyone comment on. */
export async function linesShown(git: Git, base: string, commit: string): Promise<Map<string, LineRange[]>> {
  const shown = new Map<string, LineRange[]>()
  for (const file of await changedFilesBetween(git, base, commit)) {
    const text = file.isBinary || file.status === 'deleted' ? '' : ((await linesIn(git, base, commit, file)) ?? '')
    const ranges = [...text.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].map(([, first, count = '1']): LineRange => [Number(first), Number(first) + Number(count) - 1])
    shown.set(file.name, ranges.filter(([first, last]) => last >= first))
  }
  return shown
}

/** The changed lines of one of those files, with a few around them. */
export async function diffOf(git: Git, base: string, commit: string, file: ChangedFile): Promise<FileDiff> {
  return shorten(file.isBinary ? '' : ((await linesIn(git, base, commit, file)) ?? ''))
}

/** Only as much as a page can show. */
export function shorten(lines: string): FileDiff {
  if (lines.length <= MAX_DIFF) return { text: lines }
  return { text: lines.slice(0, lines.lastIndexOf('\n', MAX_DIFF)), isCut: true }
}

/** Undefined when it isn't text. */
async function linesIn(git: Git, base: string, commit: string, { name, before }: ChangedFile): Promise<string | undefined> {
  const what = before === undefined ? [base, commit, '--', `:(top,literal)${name}`] : [`${base}:${before}`, `${commit}:${name}`]
  return onlyLines(await git([...DIFF, ...what]))
}

/** What git says about one file, without the names. Undefined when it isn't text. */
export function onlyLines(text: string): string | undefined {
  if (text.includes('\0')) return undefined
  // What is before the first `@@` only repeats the names.
  const start = text.search(/^@@ /m)
  return start === -1 ? '' : text.slice(start)
}
