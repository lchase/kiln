import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { replaceFactory } from '../../src/factory/write.js'

it('puts the files of another factory in the folder, and touches nothing else', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'kiln2-write-'))
  const files = (all: Record<string, string>) => new Map(Object.entries(all).map(([name, text]) => [name, Buffer.from(text)]))
  const before = files({ 'factory.yaml': 'a', 'workers/old/worker.md': 'old', 'stages/plan.md': 'plan', '.imported/x/SKILL.md': 'x' })
  for (const [name, text] of [...before, ['stages/notes.txt', Buffer.from('mine')] as const]) {
    if (name.startsWith('.')) continue
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    writeFileSync(path.join(folder, name), text)
  }
  replaceFactory(folder, before, files({ 'factory.yaml': 'b', 'workers/new/worker.md': 'new', '.imported/y/SKILL.md': 'y' }))
  const read = (name: string) => readFileSync(path.join(folder, name), 'utf8')
  expect([read('factory.yaml'), read('workers/new/worker.md'), read('stages/notes.txt')]).toEqual(['b', 'new', 'mine'])
  for (const gone of ['workers/old', 'stages/plan.md', '.imported']) expect(existsSync(path.join(folder, gone))).toBe(false)
})
