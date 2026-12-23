import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'

/** A path that can't be used, with a reason that reads well after "it". */
export class UnusablePathError extends Error {}

/** Reads a factory folder, never leaving it and never following a symlink. Remembers every file it read, so the
 * exact version that was checked can be saved and named. */
export class FactoryFiles {
  readonly root: string
  readonly #read = new Map<string, Buffer>()

  constructor(root: string) {
    this.root = realpathSync(root)
  }

  /** The file's text, or undefined when there is no such file. */
  read(file: string): string | undefined {
    const name = this.#normalize(file)
    if (!this.#read.has(name)) {
      if (this.#kind(name) !== 'file') return undefined
      this.#read.set(name, readFileSync(path.join(this.root, name)))
    }
    return this.#read.get(name)?.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  }

  /** Names in a folder, sorted, without hidden ones. Empty when there is no such folder. */
  list(dir: string): { name: string; isDir: boolean }[] {
    if (this.#kind(dir) !== 'dir') return []
    return readdirSync(path.join(this.root, dir))
      .filter((name) => !name.startsWith('.'))
      .sort()
      .map((name) => ({ name, isDir: this.#kind(`${dir}/${name}`) === 'dir' }))
  }

  /** Reads everything under a folder, so it is part of the version. Returns the files' paths. */
  readAll(dir: string): string[] {
    return this.list(dir).flatMap(({ name, isDir }) => {
      const child = `${dir}/${name}`
      if (isDir) return this.readAll(child)
      this.read(child)
      return [child]
    })
  }

  /** Every file read so far, by path. */
  contents(): Map<string, Buffer> {
    return new Map([...this.#read].sort(([a], [b]) => (a < b ? -1 : 1)))
  }

  /** The same files with the same contents always give the same version. */
  version(): string {
    const hash = createHash('sha256')
    for (const [file, content] of this.contents()) hash.update(`${file}\0${content.length}\0`).update(content)
    return hash.digest('hex').slice(0, 16)
  }

  #normalize(file: string): string {
    const name = path.posix.normalize(file)
    if (path.isAbsolute(file) || name === '..' || name.startsWith('../') || file.includes('\\')) {
      throw new UnusablePathError(`"${file}" is outside the factory folder`)
    }
    return name
  }

  #kind(name: string): 'file' | 'dir' | undefined {
    let current = this.root
    let kind: 'file' | 'dir' | undefined
    for (const part of name.split('/')) {
      current = path.join(current, part)
      const stat = lstatSync(current, { throwIfNoEntry: false })
      if (!stat) return undefined
      if (stat.isSymbolicLink()) {
        throw new UnusablePathError(`"${path.relative(this.root, current)}" is a symbolic link, which Kiln doesn't follow`)
      }
      kind = stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : undefined
      if (kind !== 'dir') return current === path.join(this.root, name) ? kind : undefined
    }
    return kind
  }
}
