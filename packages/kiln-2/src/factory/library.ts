import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Problem } from './problem.js'
import { readFactory } from './read.js'
import type { FindImport } from './skills.js'
import type { Factory } from './types.js'

/** Keeps a copy of every valid factory version, so a task can finish on the version it started with and a broken
 * edit never stops work. */
export class FactoryLibrary {
  readonly #dir: string

  constructor(
    home: string,
    /** Gives the files that a factory takes from other repositories. A saved version has its own copy of them. */
    private readonly find?: FindImport,
  ) {
    this.#dir = path.join(home, 'factories')
  }

  /** Reads the factory folder. A valid one becomes the current version. After a mistake, the last good version
   * stays current and the mistakes are returned beside it. `isSaved` for the folder of a saved version, which has everything that it uses. */
  refresh(root: string, isSaved = false): { factory: Factory | undefined; problems: Problem[] } {
    let result: ReturnType<typeof readFactory>
    try {
      result = readFactory(root, isSaved ? undefined : this.find)
    } catch (err) {
      const message = `can't be read: ${err instanceof Error ? err.message : String(err)}`
      return { factory: this.current(), problems: [{ file: root, message }] }
    }
    if (!result.ok) return { factory: this.current(), problems: result.problems }

    this.#save(result.factory.version, result.files)
    return { factory: result.factory, problems: [] }
  }

  /** The last version that was valid, also after a restart. */
  current(): Factory | undefined {
    const pointer = path.join(this.#dir, 'current')
    return existsSync(pointer) ? this.get(readFileSync(pointer, 'utf8').trim()) : undefined
  }

  /** A saved version. Undefined when it was never saved, or its copy was changed since. */
  get(version: string): Factory | undefined {
    return this.read(version)?.factory
  }

  /** The same, with the files that it was read from. */
  read(version: string): { factory: Factory; files: Map<string, Buffer> } | undefined {
    const dir = this.folder(version)
    if (!/^[0-9a-f]{16}$/.test(version) || !existsSync(dir)) return undefined
    const result = readFactory(dir)
    return result.ok && result.factory.version === version ? { factory: result.factory, files: result.files } : undefined
  }

  /** Where a saved version's files are. */
  folder(version: string): string {
    return path.join(this.#dir, version)
  }

  #save(version: string, files: Map<string, Buffer>): void {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 })
    const temp = mkdtempSync(path.join(this.#dir, '.new-'))
    try {
      if (!this.get(version)) {
        const copy = path.join(temp, 'files')
        for (const [file, content] of files) {
          mkdirSync(path.dirname(path.join(copy, file)), { recursive: true })
          writeFileSync(path.join(copy, file), content)
        }
        rmSync(path.join(this.#dir, version), { recursive: true, force: true })
        renameSync(copy, path.join(this.#dir, version))
      }
      writeFileSync(path.join(temp, 'current'), `${version}\n`)
      renameSync(path.join(temp, 'current'), path.join(this.#dir, 'current'))
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
}
