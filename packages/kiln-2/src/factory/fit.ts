import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

type Files = Map<string, Buffer>

/** Puts what is different from `base` to `changed` into `yours`, which may have changed since `base` too. `conflicts` are the files in which both changed the same place. */
export async function fitInto(yours: Files, base: Files, changed: Files): Promise<{ files: Files; conflicts: string[] }> {
  const files = new Map(yours)
  const conflicts: string[] = []
  for (const name of new Set([...base.keys(), ...changed.keys()])) {
    const [mine, was, is] = [yours.get(name), base.get(name), changed.get(name)]
    if (same(was, is) || same(mine, is)) continue
    if (same(mine, was)) {
      if (is) files.set(name, is)
      else files.delete(name)
      continue
    }
    const merged = mine && was && is ? await merge(mine, was, is) : undefined
    if (merged) files.set(name, merged)
    else conflicts.push(name)
  }
  return { files, conflicts }
}

const same = (a: Buffer | undefined, b: Buffer | undefined) => (a && b ? a.equals(b) : a === b)

/** Undefined when both changed the same lines. */
async function merge(mine: Buffer, was: Buffer, is: Buffer): Promise<Buffer | undefined> {
  const folder = mkdtempSync(path.join(tmpdir(), 'kiln2-merge-'))
  try {
    for (const [name, content] of [['mine', mine], ['was', was], ['is', is]] as const) writeFileSync(path.join(folder, name), content)
    const { stdout } = await promisify(execFile)('git', ['merge-file', '-p', 'mine', 'was', 'is'], { cwd: folder, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
    return stdout
  } catch (err) {
    // It ends with the number of places that don't fit together.
    const { code } = err as { code?: unknown }
    if (typeof code === 'number' && code > 0 && code < 128) return undefined
    throw err
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
