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
  readonly #mounts = new Map<string, string>()

  constructor(root: string) {
    this.root = realpathSync(root)
  }

  /** Shows a folder from elsewhere as if it were in here under this name. */
  mount(name: string, dir: string): void {
    this.#mounts.set(name, realpathSync(dir))
  }

  /** The file's text, or undefined when there is no such file. */
  read(file: string): string | undefined {
    const name = this.#normalize(file)
    if (!this.#read.has(name)) {
      if (this.#kind(name) !== 'file') return undefined
      this.#read.set(name, readFileSync(this.#place(name)))
    }
    return toText(this.#read.get(name))
  }

  /** The same, without making the file part of the version. */
  peek(file: string): string | undefined {
    const name = this.#normalize(file)
    return this.#kind(name) === 'file' ? toText(readFileSync(this.#place(name))) : undefined
  }

  /** Names in a folder, sorted, without hidden ones. Empty when there is no such folder. */
  list(dir: string, { skipLinks = false } = {}): { name: string; isDir: boolean }[] {
    const folder = this.#normalize(dir)
    if (this.#kind(folder) !== 'dir') return []
    return readdirSync(this.#place(folder), { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.') && !(skipLinks && entry.isSymbolicLink()))
      .map(({ name }) => name)
      .sort()
      .map((name) => ({ name, isDir: this.#kind(`${folder}/${name}`) === 'dir' }))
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

  /** The folder that a name is really in, and the rest of the name. */
  #split(name: string): [root: string, rest: string] {
    for (const [mount, dir] of this.#mounts) if (name === mount || name.startsWith(`${mount}/`)) return [dir, name.slice(mount.length + 1)]
    return [this.root, name]
  }

  readonly #place = (name: string) => path.join(...this.#split(name))

  #kind(name: string): 'file' | 'dir' | undefined {
    const [root, rest] = this.#split(name)
    let current = root
    let kind: 'file' | 'dir' | undefined
    if (rest === '') return 'dir'
    for (const part of rest.split('/')) {
      current = path.join(current, part)
      const stat = lstatSync(current, { throwIfNoEntry: false })
      if (!stat) return undefined
      if (stat.isSymbolicLink()) {
        throw new UnusablePathError(`"${path.relative(root, current)}" is a symbolic link, which Kiln doesn't follow`)
      }
      kind = stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : undefined
      if (kind !== 'dir') return current === path.join(root, rest) ? kind : undefined
    }
    return kind
  }
}

const toText = (content: Buffer | undefined) => content?.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
