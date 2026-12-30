import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { FactoryLibrary } from '../../src/factory/library.js'
import { VersionHistory } from '../../src/factory/versions.js'
import { copyExample } from './helpers.js'

describe('versions of a factory', () => {
  let library: FactoryLibrary
  let history: VersionHistory
  let source: ReturnType<typeof copyExample>
  beforeEach(() => {
    library = new FactoryLibrary(mkdtempSync(path.join(tmpdir(), 'kiln2-versions-')))
    history = new VersionHistory(library)
    source = copyExample('simple')
  })

  const save = () => {
    const { factory, problems } = library.refresh(source.root)
    expect(problems).toEqual([])
    return factory!.version
  }
  const changes = async (from: string, to: string) => (await history.between(from, to))?.changes.map(({ text }) => text)
  const used = (...versions: string[]) => versions.map((version, index) => ({ version, since: `2026-12-0${index + 1}T00:00:00.000Z`, unfinished: 0 }))

  it('say in words what is different', async () => {
    const first = save()
    source.replace('factory.yaml', 'model: sonnet', 'model: opus')
    source.write('workers/builder/skills/tdd/SKILL.md', '---\nname: tdd\ndescription: Tests first\n---\nDo it.\n')
    const second = save()
    expect(await changes(first, second)).toEqual(['Plan: opus instead of sonnet', 'Build: now with the skill tdd'])
    expect((await changes(second, first))![1]).toBe('Build: without the skill tdd')

    source.write('workers/builder/skills/tdd/SKILL.md', '---\nname: tdd\ndescription: Tests first\n---\nDo it well.\n')
    const third = save()
    expect(await changes(second, third)).toEqual(['Changed skill: tdd'])
    expect(await changes(third, third)).toEqual([])
  })

  it('say when another model chooses the way, only where one does', async () => {
    const route = (when: string) => source.replace('factory.yaml', 'to: build', `to:\n        - { stage: build, when: ${when} }\n        - { stage: end, when: There is nothing to do }`)
    route('There is work')
    const first = save()
    source.replace('factory.yaml', 'model: sonnet', 'model: opus')
    expect(await changes(first, save())).toEqual(['Plan: opus instead of sonnet', 'Choosing the way (lead): opus instead of sonnet'])
  })

  it('count as the same when only the setup of a repository or a comment is different', async () => {
    const first = save()
    source.replace('factory.yaml', 'name: Simple', '# A comment\nname: Simple')
    const comment = save()
    source.replace('factory.yaml', 'repositories:', 'repositories:\n  - { owner: me, name: other, x-kiln: { checks: [npm test] } }')
    const setup = save()
    source.replace('workers/builder/worker.md', 'model: opus', 'model: haiku')
    const model = save()

    const list = history.list(used(first, comment, setup), new Map([[comment, 'With a comment']]))
    expect(list.map(({ version }) => version)).toEqual([first, comment, setup, model])
    expect(new Set(list.map(({ workings }) => workings)).size).toBe(2)
    expect(list[0]!.workings).toBe(list[2]!.workings)
    expect(list[0]).not.toHaveProperty('before')
    expect(list[1]).toMatchObject({ name: 'With a comment', before: first, changes: [{ text: 'Nothing that Kiln uses, such as a comment in factory.yaml' }] })
    expect(list[2]!.changes).toEqual([{ text: 'New repository: me/other', isSetup: true }])
    expect(list[3]).toMatchObject({ isCurrent: true, unfinished: 0, changes: [{ text: 'Build: haiku instead of opus' }] })
    expect(list[3]).not.toHaveProperty('since')
  })

  it('show each changed file with its lines', async () => {
    source.write('workers/builder/skills/old/SKILL.md', '---\nname: old\ndescription: Old\n---\nOld.\n')
    const first = save()
    source.replace('factory.yaml', 'name: Simple', 'name: Simpler')
    rmSync(source.file('workers/builder/skills/old'), { recursive: true })
    source.write('workers/planner/skills/new/SKILL.md', '---\nname: new\ndescription: Something else altogether\n---\nThis one has nothing in common with it.\n')
    const second = save()

    const { files } = (await history.between(first, second))!
    expect(files.map(({ name, status, added, removed }) => [name, status, added, removed])).toEqual([
      ['factory.yaml', 'changed', 1, 1],
      ['workers/builder/skills/old/SKILL.md', 'deleted', 0, 5],
      ['workers/planner/skills/new/SKILL.md', 'added', 5, 0],
    ])
    expect((await history.diffOf(first, second, 'factory.yaml'))!.text).toMatch(/^@@ [\s\S]*\n-name: Simple\n\+name: Simpler\n/)
    expect((await history.diffOf(first, second, 'workers/builder/skills/old/SKILL.md'))!.text).toContain('\n-Old.')
    expect((await history.diffOf(first, second, 'workers/planner/skills/new/SKILL.md'))!.text).toContain('\n+name: new')
    expect(await history.diffOf(first, second, '../current')).toBeUndefined()
  })

  it('go on without a copy that is gone, and look nowhere else', async () => {
    const first = save()
    source.replace('factory.yaml', 'name: Simple', 'name: Simpler')
    const second = save()
    rmSync(library.folder(first), { recursive: true })
    const [old, now] = history.list(used(first, second), new Map())
    expect(old!.workings).toBe(first)
    expect(now).toMatchObject({ before: first })
    expect(now!.changes).toBeUndefined()
    expect(await history.between(first, second)).toBeUndefined()
    expect(await history.between('..', second)).toBeUndefined()
    expect(await history.diffOf('../..', second, 'factory.yaml')).toBeUndefined()
  })
})
