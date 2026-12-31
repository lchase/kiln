import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SavedFactory } from './changes.js'
import { formatProblem, type Problem } from './problem.js'
import type { Factory } from './types.js'

type Files = Map<string, Buffer>

/** A saved factory has its own copy of what it takes from other repositories. Your folder only names it. */
const isImported = (file: string) => file.split('/')[0]!.startsWith('.')

/** Gives the folder the files of `now` instead of those of `before`. Other files in it, which Kiln doesn't read, stay. */
export function replaceFactory(folder: string, before: Files, now: Files): void {
  for (const file of before.keys()) {
    if (now.has(file) || isImported(file)) continue
    rmSync(path.join(folder, file), { force: true })
    removeEmpty(folder, path.dirname(file))
  }
  for (const [file, content] of now) {
    if (isImported(file)) continue
    const target = path.join(folder, file)
    if (existsSync(target) && readFileSync(target).equals(content)) continue
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
}

/** Puts a saved factory in your folder. When that doesn't give the same factory, your files come back, and it says why. */
export function takeOver(folder: string, before: SavedFactory, now: SavedFactory, read: () => { factory: Factory | undefined; problems: Problem[] }): string | undefined {
  replaceFactory(folder, before.files, now.files)
  const { factory, problems } = read()
  if (problems.length === 0 && factory?.version === now.factory.version) return undefined
  replaceFactory(folder, now.files, before.files)
  return `Something else in ${folder} doesn't fit this factory, so Kiln put your files back.${problems.map((problem) => `\n${formatProblem(problem)}`).join('')}`
}

/** An empty folder would count as a part of the factory that lacks its file. */
function removeEmpty(folder: string, dir: string): void {
  for (let at = dir; at !== '.'; at = path.dirname(at)) {
    const full = path.join(folder, at)
    if (!existsSync(full) || readdirSync(full).length > 0) return
    rmdirSync(full)
  }
}
