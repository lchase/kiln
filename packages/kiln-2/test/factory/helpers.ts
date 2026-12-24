import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { formatProblem } from '../../src/factory/problem.js'
import { readFactory } from '../../src/factory/read.js'
import type { Factory } from '../../src/factory/types.js'

export const EXAMPLES = path.join(import.meta.dirname, '..', '..', 'examples')

/** A copy of an example factory to break. */
export function copyExample(name: 'simple' | 'delivery') {
  const root = path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-factory-')), name)
  cpSync(path.join(EXAMPLES, name), root, { recursive: true })
  const file = (relative: string) => path.join(root, relative)
  return {
    root,
    file,
    write(relative: string, text: string) {
      mkdirSync(path.dirname(file(relative)), { recursive: true })
      writeFileSync(file(relative), text)
    },
    /** Fails when the text isn't there, so a test can't pass without its change. */
    replace(relative: string, from: string, to: string) {
      const text = readFileSync(file(relative), 'utf8')
      if (!text.includes(from)) throw new Error(`${relative} doesn't contain: ${from}`)
      writeFileSync(file(relative), text.replace(from, () => to))
    },
    problems(): string[] {
      const result = readFactory(root)
      return result.ok ? [] : result.problems.map(formatProblem)
    },
    load(): Factory {
      const result = readFactory(root)
      if (!result.ok) throw new Error(result.problems.map(formatProblem).join('\n'))
      return result.factory
    },
  }
}

/** The delivery example without the two things Kiln can't do yet: stages at the same time, and routes that the foreman
 * decides. */
export function copyRunnableDelivery() {
  const factory = copyExample('delivery')
  factory.replace('factory.yaml', '        - stage: end\n          when: The ticket is unclear or contradicts itself.\n', '')
  factory.replace('factory.yaml', '          x-kiln: { parallel: true }\n', '')
  factory.replace('factory.yaml', '            - stage: end\n              when: Nothing changes for users, so there is nothing to show.\n', '')
  return factory
}
