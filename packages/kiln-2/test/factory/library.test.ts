import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { FactoryLibrary } from '../../src/factory/library.js'
import { copyExample } from './helpers.js'

describe('FactoryLibrary', () => {
  let home: string
  let library: FactoryLibrary
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'kiln2-library-'))
    library = new FactoryLibrary(home)
  })

  it('keeps the last good version when an edit is invalid, also after a restart', () => {
    const source = copyExample('simple')
    const good = library.refresh(source.root).factory
    expect(good?.name).toBe('Simple')

    source.replace('factory.yaml', 'to: build', 'to: biuld')
    const broken = library.refresh(source.root)
    expect(broken.problems).toHaveLength(1)
    expect(broken.factory).toEqual(good)
    expect(new FactoryLibrary(home).current()).toEqual(good)

    source.replace('factory.yaml', 'to: biuld', 'to: build')
    expect(library.refresh(source.root)).toEqual({ factory: good, problems: [] })
  })

  it('keeps the last good version when the folder is gone', () => {
    const source = copyExample('simple')
    const good = library.refresh(source.root).factory
    rmSync(source.root, { recursive: true })
    expect(library.refresh(source.root)).toMatchObject({ factory: good, problems: [{ message: expect.stringContaining("can't be read") }] })
  })

  it('has no version when the first one is invalid', () => {
    const source = copyExample('simple')
    source.write('factory.yaml', 'name: x\n')
    expect(library.refresh(source.root).factory).toBeUndefined()
    expect(library.current()).toBeUndefined()
  })

  it('changes version with any file that matters, and still has the old one', () => {
    const source = copyExample('simple')
    const first = library.refresh(source.root).factory!
    source.write('stages/build.md', 'Build it another way.')
    const second = library.refresh(source.root).factory!

    expect(second.version).not.toBe(first.version)
    expect(library.current()).toEqual(second)
    expect(library.get(first.version)).toEqual(first)

    source.write('README.md', 'Not part of the factory.')
    expect(library.refresh(source.root).factory?.version).toBe(second.version)
  })

  it('keeps everything it could not run in the saved copy', () => {
    const source = copyExample('delivery')
    source.write('automations/nightly/automation.md', '---\nextends: "@me/nightly"\n---\nRun.')
    const factory = library.refresh(source.root).factory!
    expect(library.current()).toEqual(factory)
    expect(factory.notYet.some(({ file }) => file === 'automations/nightly/automation.md')).toBe(true)
  })

  it('does not use a saved copy that was changed, and repairs it', () => {
    const source = copyExample('simple')
    const factory = library.refresh(source.root).factory!
    writeFileSync(path.join(home, 'factories', factory.version, 'stages', 'build.md'), 'Do something else.')
    expect(library.get(factory.version)).toBeUndefined()

    library.refresh(source.root)
    expect(library.get(factory.version)).toEqual(factory)
    expect(readdirSync(path.join(home, 'factories')).sort()).toEqual([factory.version, 'current'].sort())
  })

  it('only looks for versions by name', () => {
    expect(library.get('../..')).toBeUndefined()
  })
})
