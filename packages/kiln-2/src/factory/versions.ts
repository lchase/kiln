import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { SAFE_GIT } from '../run/commit.js'
import { DIFF, onlyLines, shorten } from '../run/diff.js'
import type { ChangedFile, FileDiff } from '../task.js'
import type { FactoryVersion, VersionChange } from '../factory-versions.js'
import { changesBetween, workingsOf } from './changes.js'
import type { FactoryLibrary } from './library.js'

const STATUS: Record<string, ChangedFile['status']> = { A: 'added', D: 'deleted', R: 'renamed' }

/** The versions of the factory that tasks ran on, and what changed from one to the next. */
export class VersionHistory {
  /** What is known about a saved version never changes. */
  readonly #workings = new Map<string, string>()
  readonly #changes = new Map<string, FactoryVersion['changes']>()

  constructor(private readonly library: FactoryLibrary) {}

  /** `used` is oldest first. The newest version comes last, also when no task ran on it yet. */
  list(used: { version: string; since: string; unfinished: number }[], names: Map<string, string>): FactoryVersion[] {
    const current = this.library.current()?.version
    const all = current === undefined || used.some(({ version }) => version === current) ? used : [...used, { version: current, unfinished: 0 }]
    return all.map(({ version, ...rest }, index) => {
      const before = all[index - 1]?.version
      const name = names.get(version)
      return {
        version, ...rest,
        ...(name !== undefined ? { name } : {}),
        ...(version === current ? { isCurrent: true as const } : {}),
        // A copy that is gone is like no other.
        workings: this.#workingsOf(version) ?? version,
        ...(before !== undefined ? { before, changes: this.changesBetween(before, version) } : {}),
      }
    })
  }

  /** Undefined when Kiln has no copy of one of them any more. */
  async between(from: string, to: string): Promise<VersionChange | undefined> {
    const changes = this.changesBetween(from, to)
    return changes && { changes, files: await this.#files(from, to) }
  }

  /** The changed lines of one file. Undefined when it isn't different. */
  async diffOf(from: string, to: string, name: string): Promise<FileDiff | undefined> {
    if (!this.changesBetween(from, to)) return undefined
    const file = (await this.#files(from, to)).find((changed) => changed.name === name)
    if (!file) return undefined
    const old = file.status === 'added' ? '/dev/null' : `${from}/${file.before ?? name}`
    return shorten(onlyLines(await this.#git('--unified=3', '--', old, file.status === 'deleted' ? '/dev/null' : `${to}/${name}`)) ?? '')
  }

  #workingsOf(version: string): string | undefined {
    const known = this.#workings.get(version)
    if (known !== undefined) return known
    const saved = this.library.read(version)
    if (!saved) return undefined
    const workings = workingsOf(saved)
    this.#workings.set(version, workings)
    return workings
  }

  /** What is different in words. Undefined when there is no copy of one of them. */
  changesBetween(from: string, to: string): FactoryVersion['changes'] {
    const key = `${from} ${to}`
    // The words stay true when a copy is gone, but there are no files to show then.
    const known = this.#changes.get(key)
    if (known && existsSync(this.library.folder(from)) && existsSync(this.library.folder(to))) return known
    const [before, after] = [this.library.read(from), this.library.read(to)]
    if (!before || !after) return undefined
    const changes = changesBetween(before, after)
    this.#changes.set(key, changes)
    return changes
  }

  async #files(from: string, to: string): Promise<ChangedFile[]> {
    if (from === to) return []
    const list = async (how: string) => (await this.#git(how, '--find-renames', '-z', '--', from, to)).split('\0')
    const own = (name: string) => name.slice(name.indexOf('/') + 1)
    const counts = new Map<string, Pick<ChangedFile, 'added' | 'removed' | 'isBinary'>>()
    const numbers = await list('--numstat')
    while (numbers.length > 1) {
      const [added, removed] = numbers.shift()!.split('\t')
      const [old, now] = numbers.splice(0, 2)
      counts.set(own(now === '/dev/null' ? old! : now!), { added: Number(added) || 0, removed: Number(removed) || 0, ...(added === '-' ? { isBinary: true as const } : {}) })
    }
    const files: ChangedFile[] = []
    const names = await list('--name-status')
    while (names.length > 1) {
      const status = STATUS[names.shift()!.charAt(0)] ?? 'changed'
      const first = own(names.shift()!)
      const name = status === 'renamed' ? own(names.shift()!) : first
      files.push({ name, ...(status === 'renamed' ? { before: first } : {}), status, isTest: false, ...(counts.get(name) ?? { added: 0, removed: 0 }) })
    }
    // The file that says how it all fits together comes first.
    return files.sort((a, b) => Number(b.name === 'factory.yaml') - Number(a.name === 'factory.yaml') || a.name.localeCompare(b.name))
  }

  /** Compares two folders or files that are in no repository. */
  async #git(...args: string[]): Promise<string> {
    const options = { cwd: this.library.folder(''), env: { ...process.env, ...SAFE_GIT.env, GIT_DIR: '/dev/null' }, maxBuffer: 64 * 1024 * 1024 }
    try {
      return (await promisify(execFile)('git', [...DIFF.filter((arg) => !arg.startsWith('--unified')), '--no-index', ...args], options)).stdout
    } catch (err) {
      // 1 means that they differ.
      const { code, stdout } = err as { code?: unknown; stdout?: string }
      if (code === 1 && stdout !== undefined) return stdout
      throw err
    }
  }
}
