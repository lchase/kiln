import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

type Add = (name: string, version: string) => void

interface NpmLock {
  packages?: Record<string, { name?: string; version?: string; link?: boolean }>
  dependencies?: Record<string, NpmDependency>
}
interface NpmDependency {
  version?: string
  dependencies?: Record<string, NpmDependency>
}

const TOML = /^\[\[package\]\]\r?\nname = "([^"]+)"\r?\nversion = "([^"]+)"/gm
const NODE_MODULES = 'node_modules/'

const each = (pattern: RegExp) => (text: string, add: Add) => {
  for (const [, name, version] of text.matchAll(pattern)) add(name!, version!)
}

/** The lock files that Kiln can read, with how. */
const READERS: Record<string, (text: string, add: Add) => void> = {
  'package-lock.json': readNpm,
  'npm-shrinkwrap.json': readNpm,
  'yarn.lock': (text, add) => {
    for (const [, name, version] of text.matchAll(/^"?(@?[^@\s"]+)@[^\n]*:\r?\n {2}version:? "?([^"\s]+)"?/gm)) if (version !== '0.0.0-use.local') add(name!, version!)
  },
  'pnpm-lock.yaml': each(/^ {2}['"]?\/?((?:@[^/@\s]+\/)?[^/@\s'"]+)[@/](\d+\.\d+\.[^(:'"\s_]*)/gm),
  'poetry.lock': each(TOML),
  'uv.lock': each(TOML),
  'Cargo.lock': each(TOML),
  'Gemfile.lock': each(/^ {4}([\w.-]+) \(([^)\s]+)\)\r?$/gm),
  'composer.lock': (text, add) => {
    const { packages = [], 'packages-dev': dev = [] } = JSON.parse(text) as Record<string, { name: string; version: string }[] | undefined>
    for (const { name, version } of [...packages, ...dev]) add(name, version)
  },
  'go.mod': each(/^(?:require )?\s*([\w-]+(?:\.[\w-]+)+(?:\/[\w.~-]+)*) (v\d\S*)/gm),
}

function readNpm(text: string, add: Add): void {
  const { packages, dependencies } = JSON.parse(text) as NpmLock
  if (packages) {
    for (const [place, { name, version, link }] of Object.entries(packages)) {
      const at = place.lastIndexOf(NODE_MODULES)
      if (at !== -1 && version && !link) add(name ?? place.slice(at + NODE_MODULES.length), version)
    }
    return
  }
  const walk = (all: Record<string, NpmDependency> = {}) => {
    for (const [name, { version, dependencies: inside }] of Object.entries(all)) {
      if (version) add(name, version)
      walk(inside)
    }
  }
  walk(dependencies)
}

/** Folders that hold what was installed or built. */
const LEAVE_OUT = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'target', '.venv', 'venv'])
const MAX_BYTES = 50 * 1024 * 1024

/** The lock files in this folder. Links aren't followed, because an agent may have made them. */
function lockFilesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return LEAVE_OUT.has(entry.name) ? [] : lockFilesIn(file)
    return entry.isFile() && Object.hasOwn(READERS, entry.name) && lstatSync(file).size <= MAX_BYTES ? [file] : []
  })
}

/** Which versions of each package the lock files name, all together. Undefined when there is no lock file that Kiln can read. */
export function lockedVersions(worktree: string): ((name: string) => string[]) | undefined {
  const found = new Map<string, Set<string>>()
  const files = lockFilesIn(worktree)
  for (const file of files) {
    try {
      READERS[path.basename(file)]!(readFileSync(file, 'utf8'), (name, version) => {
        const key = sameName(name)
        found.set(key, (found.get(key) ?? new Set()).add(plainVersion(version)))
      })
    } catch {
      // Half of the answer could make a true claim look false.
      return undefined
    }
  }
  return files.length === 0 ? undefined : (name) => [...(found.get(sameName(name)) ?? [])].sort()
}

/** Python takes these for the same, and elsewhere no two packages differ only by them in practice. */
const sameName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-')
export const plainVersion = (version: string): string => version.trim().replace(/^v(?=\d)/, '')
