import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeFactory } from '../../src/factory/describe.js'
import { FactoryLibrary } from '../../src/factory/library.js'
import { formatProblem } from '../../src/factory/problem.js'
import { readFactory } from '../../src/factory/read.js'
import type { FindImport } from '../../src/factory/skills.js'
import type { Factory, WorkStage } from '../../src/factory/types.js'
import { copyExample } from './helpers.js'

const COMMIT = 'a'.repeat(40)
const skill = (name: string, text = 'Do it well.', more = '') => `---\nname: ${name}\ndescription: Use it: often\n${more}---\n\n${text}\n`

/** The simple example, with the text `keys` as its build stage's `x-kiln`. */
function withSkills(keys = '') {
  const factory = copyExample('simple')
  factory.write('skills/tdd/SKILL.md', skill('tdd'))
  factory.write('skills/review/SKILL.md', skill('review'))
  factory.write('workers/builder/skills/implement/SKILL.md', skill('implement', 'Implement $ARGUMENTS', 'disable-model-invocation: true\n'))
  if (keys) factory.replace('factory.yaml', '      prompt: { file: stages/build.md }\n', `      prompt: { file: stages/build.md }\n      x-kiln: ${keys}\n`)
  return factory
}
const stage = (factory: Factory, name: string) => factory.workflow?.stages.find((one) => one.name === name) as WorkStage
const names = ({ skills }: WorkStage) => skills.map(({ name }) => name)

describe('skills of a stage', () => {
  it('are its lead and the ones it names', () => {
    const factory = withSkills('{ skill: implement, skills: [tdd] }').load()
    expect(factory.notYet).toEqual([])
    expect(stage(factory, 'build')).toMatchObject({ lead: { name: 'implement', dir: 'workers/builder/skills/implement' }, skills: [{ name: 'tdd', dir: 'skills/tdd' }] })
    expect(describeFactory(factory)).toContain('build (builder, starts with /implement, can use tdd,')
  })

  it("are all of its worker's when it names none, and none for an empty list", () => {
    const all = withSkills().load()
    expect(names(stage(all, 'build'))).toEqual(['implement', 'review', 'tdd'])
    expect(names(stage(all, 'plan'))).toEqual(['review', 'tdd'])
    expect(names(stage(withSkills('{ skill: tdd }').load(), 'build'))).toEqual(['implement', 'review'])
    expect(names(stage(withSkills('{ skills: [] }').load(), 'build'))).toEqual([])
  })

  it("prefer the worker's own to the factory's", () => {
    const factory = withSkills('{ skills: [tdd] }')
    factory.write('workers/builder/skills/tdd/SKILL.md', skill('tdd'))
    expect(stage(factory.load(), 'build').skills).toEqual([{ name: 'tdd', dir: 'workers/builder/skills/tdd' }])
  })

  it('must exist', () => {
    expect(withSkills('{ skill: ship, skills: [tdd, nope] }').problems()).toEqual([
      expect.stringMatching(/^factory.yaml:\d+: .*skill: "builder" has no skill "ship". It has: implement, review, tdd$/),
      expect.stringContaining('"builder" has no skill "nope"'),
    ])
  })

  it("can't lead when they would lose the task", () => {
    const factory = withSkills('{ skill: tdd }')
    factory.write('skills/tdd/SKILL.md', skill('tdd', 'Test $1 with $2.'))
    expect(factory.problems()).toEqual([expect.stringContaining('would lose the rest of the task')])
    factory.write('skills/tdd/SKILL.md', skill('tdd', 'Test $1. All of it: $ARGUMENTS'))
    expect(factory.problems()).toEqual([])
  })

  it('need a SKILL.md, a usable name, and a name of their own', () => {
    const factory = withSkills('{ skill: missing }')
    factory.write('skills/empty/notes.md', 'x')
    factory.write('skills/odd/SKILL.md', skill('../up'))
    factory.write('skills/twin/SKILL.md', skill('tdd'))
    // Not also that "missing" is missing, because one of these can be the reason.
    expect(factory.problems()).toEqual([
      'skills/empty/SKILL.md: is missing',
      'skills/odd/SKILL.md: has the name "../up". Use only letters, digits, "-" and "_"',
      'skills/twin/SKILL.md: has the name "tdd", and so does skills/tdd/SKILL.md',
    ])
  })
})

describe('skills from another repository', () => {
  /** Stands in for a fetched commit. */
  function repository() {
    const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-import-'))
    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), text)
    }
    write('skills/engineering/tdd/SKILL.md', skill('tdd-loop'))
    write('skills/engineering/tdd/scripts/run.sh', '#!/bin/sh\necho hi\n')
    write('skills/engineering/implement/SKILL.md', skill('implement-it'))
    write('skills/writing/blog/SKILL.md', skill('blog'))
    // Links are common in repositories. They matter only inside a skill that is taken.
    symlinkSync('README.md', path.join(dir, 'skills', 'AGENTS.md'))
    return { dir, write }
  }
  const imported = (text: string) => {
    const factory = copyExample('simple')
    factory.write('imports/matt.yaml', text)
    return factory
  }
  const read = (root: string, find: FindImport) => {
    const result = readFactory(root, find)
    return result.ok ? names(stage(result.factory, 'build')) : result.problems.map(formatProblem)
  }

  it.each([
    ['a name', '[tdd-loop]', ['tdd-loop']],
    ['a path', '[engineering/implement]', ['implement-it']],
    ['a pattern', "['engineering/*']", ['implement-it', 'tdd-loop']],
    ['all but one', "['**'], exclude: [blog]", ['implement-it', 'tdd-loop']],
  ])('are chosen by %s', (_, include, expected) => {
    const { dir } = repository()
    const factory = imported(`source: matt/skills@${COMMIT}\npath: skills\nskills: { include: ${include} }\n`)
    expect(read(factory.root, () => ({ dir }))).toEqual(expected)
  })

  it.each([
    ['matt/skills', 'names no commit'],
    ['matt/skills@main', 'names "main"'],
    ['matt/skills@v1.2.0', 'names "v1.2.0"'],
    ['matt/skills@abc1234', 'names "abc1234"'],
    ['{ owner: matt, repo: skills, ref: main }', 'names "main"'],
  ])('are refused from %s', (source, expected) => {
    const factory = imported(`source: ${source}\nskills: { include: [tdd] }\n`)
    const find = () => { throw new Error('must not be fetched') }
    expect(read(factory.root, find)).toEqual([expect.stringMatching(`^imports/matt.yaml:1: source: ${expected}.*all 40 characters`)])
  })

  it('name what is missing, and what Kiln can\'t take yet', () => {
    const { dir } = repository()
    const factory = imported(`source: github.com:matt/skills@${COMMIT}\nskills:\n  include:\n    - tdd-loop\n    - nope\n`)
    expect(read(factory.root, () => ({ dir }))).toEqual(['imports/matt.yaml:5: skills.include[2]: matt/skills has no skill "nope" in commit aaaaaaa'])
    expect(read(factory.root, () => ({ problem: "can't be fetched" }))).toEqual(["imports/matt.yaml:1: source: can't be fetched"])

    const later = imported(`source: gitlab.com:matt/skills@${COMMIT}\nworkers: { include: [x] }\n`)
    expect(later.load().notYet.map(({ line }) => line).sort()).toEqual([1, 2])
  })

  it('refuse a skill with a link in it', () => {
    const { dir } = repository()
    symlinkSync('/etc/passwd', path.join(dir, 'skills/writing/blog/secret'))
    const factory = imported(`source: matt/skills@${COMMIT}\nskills: { include: [blog] }\n`)
    expect(read(factory.root, () => ({ dir }))).toEqual([expect.stringContaining('is a symbolic link')])
  })

  it('stay in the saved version, without the repository and after the factory changes', () => {
    const { dir, write } = repository()
    write('skills/engineering/tdd/more.md', 'More.')
    chmodSync(path.join(dir, 'skills/engineering/tdd/scripts/run.sh'), 0o755)
    const factory = imported(`source: matt/skills@${COMMIT}\nskills: { include: [tdd-loop] }\n`)
    const home = mkdtempSync(path.join(tmpdir(), 'kiln2-library-'))
    const saved = new FactoryLibrary(home, () => ({ dir })).refresh(factory.root).factory!

    const offline = new FactoryLibrary(home, () => ({ problem: 'offline' }))
    factory.write('imports/matt.yaml', `source: matt/skills@${COMMIT}\nskills: { include: [blog] }\n`)
    expect(offline.refresh(factory.root).problems).toEqual([expect.objectContaining({ message: 'source: offline' })])
    expect(offline.get(saved.version)).toEqual(saved)
    const [tdd] = stage(saved, 'build').skills
    expect(path.join(offline.folder(saved.version), tdd!.dir)).toMatch(/\.imported\/matt\/skills\/engineering\/tdd$/)
  })
})
