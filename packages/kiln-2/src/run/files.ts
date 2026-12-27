import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { StageFile } from '../task.js'

/** Where an agent leaves files that aren't part of the change, at the top of its worktree. */
export const HANDOVER = '.kiln-files'

/** Whether a file is in such a folder, also when an agent made it further down by mistake. */
export const isHandover = (name: string): boolean => name.split('/').includes(HANDOVER)

const MAX_FILES = 100
const MAX_FILE_MB = 10
const MAX_ALL_MB = 50
const MB = 1024 * 1024

/**
 * Moves what a stage handed over from its worktree to `target`, where no agent can reach it, with secrets removed from
 * text. An agent wrote the names too, so nothing here follows a link. Done again after a stop, it gives the same list.
 */
export function collectFiles(worktree: string, target: string, clean: (text: string) => string): StageFile[] {
  const source = path.join(worktree, HANDOVER)
  if (!existsSync(target)) {
    const names = lstatSync(source, { throwIfNoEntry: false })?.isDirectory() ? filesIn(source) : []
    if (names.length === 0) {
      rmSync(source, { recursive: true, force: true })
      return []
    }
    if (names.length > MAX_FILES) throw new Error(`it handed over ${names.length} files, and Kiln takes up to ${MAX_FILES}`)
    // Only complete once it has its real name.
    const unfinished = `${target}.unfinished`
    rmSync(unfinished, { recursive: true, force: true })
    mkdirSync(unfinished, { recursive: true })
    let all = 0
    for (const name of names) {
      const content = readRegular(path.join(source, name), name)
      all += content.length
      if (all > MAX_ALL_MB * MB) throw new Error(`its files are larger than ${MAX_ALL_MB} MB together`)
      const file = path.join(unfinished, name)
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, isText(content) ? clean(content.toString('utf8')) : content)
    }
    renameSync(unfinished, target)
  }
  // They are no part of the change.
  rmSync(source, { recursive: true, force: true })
  return filesIn(target).map((name) => ({ name, size: statSync(path.join(target, name)).size }))
}

/** The names of what a stage handed over, before or after Kiln moved it. */
export function handedOver(worktree: string, target: string): string[] {
  if (existsSync(target)) return filesIn(target)
  const source = path.join(worktree, HANDOVER)
  return lstatSync(source, { throwIfNoEntry: false })?.isDirectory() ? filesIn(source) : []
}

/** Every file below, by its path with `/`, in order. */
function filesIn(folder: string, prefix = ''): string[] {
  return readdirSync(path.join(folder, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const name = `${prefix}${entry.name}`
      if (entry.isDirectory()) return filesIn(folder, `${name}/`)
      if (!entry.isFile()) throw new Error(`${name} in ${HANDOVER} is a link or something else that isn't a file`)
      return [name]
    })
    .sort()
}

function readRegular(file: string, name: string): Buffer {
  const handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (fstatSync(handle).size > MAX_FILE_MB * MB) throw new Error(`${name} is larger than ${MAX_FILE_MB} MB`)
    return readFileSync(handle)
  } finally {
    closeSync(handle)
  }
}

function isText(content: Buffer): boolean {
  if (content.includes(0)) return false
  try {
    new TextDecoder('utf8', { fatal: true }).decode(content)
    return true
  } catch {
    return false
  }
}

/** Pictures that can't hold a script. Anything else is shown as text or saved, because an agent wrote it. */
const PICTURES: Record<string, string> = { '.gif': 'image/gif', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }

/** How a browser may show a file. */
export function typeOf(name: string, content: Buffer): string {
  return PICTURES[path.extname(name).toLowerCase()] ?? (isText(content) ? 'text/plain; charset=utf-8' : 'application/octet-stream')
}
