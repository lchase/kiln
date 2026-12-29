import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseCheck, type RawCheck } from '../../src/factory/checks.js'
import type { WorkStage } from '../../src/factory/types.js'
import { changedFiles } from '../../src/run/commit.js'
import { describeCheck, falseClaims } from '../../src/run/facts.js'
import type { HistoryEntry } from '../../src/store.js'

const worktree = mkdtempSync(path.join(tmpdir(), 'kiln2-facts-'))
mkdirSync(path.join(worktree, 'src'))
writeFileSync(path.join(worktree, 'src', 'main.ts'), 'one\ntwo\n')
symlinkSync('/etc/hosts', path.join(worktree, 'src', 'hosts'))

const claims = (raw: RawCheck, output: Record<string, unknown>, more: { changed?: string[]; handedOver?: string[]; misplaced?: string[]; history?: object[] } = {}) =>
  falseClaims({ checks: [parseCheck(raw)] } as WorkStage, output, {
    ticket: 'Fix the export\n- [ ] It saves a **CSV\n  file**, named `export.csv`.',
    worktree,
    changed: () => Promise.resolve(more.changed ?? []),
    handedOver: () => more.handedOver ?? [],
    misplaced: () => Promise.resolve(more.misplaced ?? []),
    history: (more.history ?? []) as HistoryEntry[],
  })

describe('every', () => {
  const raw = { every: 'ticket.criteria.id', in: 'plan.steps.criteria' }
  const history = [
    { type: 'visit.finished', visit: 'read#1', output: { ticket: { criteria: [{ id: 'old' }] } } },
    { type: 'visit.finished', visit: 'read#2', output: { ticket: { criteria: [{ id: 'saves' }, { id: 'names' }] } } },
  ]
  const plan = (...criteria: string[][]) => ({ plan: { steps: criteria.map((each) => ({ criteria: each })) } })

  it('takes an answer that covers the newest list', async () => {
    expect(await claims(raw, plan(['saves'], ['names', 'saves']), { history })).toEqual([])
  })

  it('names what is left out and what was made up', async () => {
    expect(await claims(raw, plan(['saves', 'fast']), { history })).toEqual([
      'plan.steps.criteria leaves out "names" from ticket.criteria.id.',
      'plan.steps.criteria has "fast", which isn\'t in ticket.criteria.id.',
    ])
  })

  it('never passes when there is nothing to compare with', async () => {
    await expect(claims(raw, plan(['saves']))).rejects.toThrow('no stage produced "ticket" yet')
  })
})

describe('installed', () => {
  const raw = { installed: 'fix.updates.name', versions: 'fix.updates.installed' }
  const fix = (...installed: string[]) => ({ fix: { updates: [{ name: 'lib', installed }] } })

  it('compares with the lock files, and says nothing without any', async () => {
    expect(await claims(raw, fix('1.0.0'))).toEqual([])
    const lock = path.join(worktree, 'package-lock.json')
    writeFileSync(lock, JSON.stringify({ packages: { 'node_modules/lib': { version: '2.0.0' }, 'node_modules/x/node_modules/lib': { version: '1.0.0' } } }))
    expect(await claims(raw, fix('v2.0.0', '1.0.0'))).toEqual([])
    expect(await claims(raw, fix('2.0.0'))).toEqual(['fix.updates.name: the lock files have "lib" in 1.0.0, 2.0.0, and `installed` says 2.0.0.'])
    expect(await claims(raw, { fix: { updates: [{ name: 'gone', installed: ['1.0.0'] }] } })).toEqual(['fix.updates.name: the lock files have "gone" in no version, and `installed` says 1.0.0.'])
    rmSync(lock)
  })
})

describe('changed', () => {
  const change = (...files: string[]) => ({ change: { files } })
  it.each([
    [change('./src/main.ts'), ['src/main.ts', 'b.ts'], []],
    [change(), [], []],
    [change('src/main.ts'), [], [expect.stringContaining("didn't change that file")]],
    [change(), ['a.ts'], ['change.files is empty, but this stage changed a.ts.']],
  ])('%j when %j changed', async (output, changed, expected) => {
    expect(await claims({ changed: 'change.files' }, output, { changed })).toEqual(expected)
  })
})

describe('exists', () => {
  const raw = { exists: 'review.findings.file', line: 'review.findings.line' }
  it.each([
    ['src/main.ts', 2, undefined],
    ['src/main.ts', 3, '"src/main.ts" has no line 3. It has 2.'],
    ['src/other.ts', 1, 'there is no file "src/other.ts".'],
    ['src', 1, 'there is no file "src".'],
    ['src/hosts', 1, 'there is no file "src/hosts".'],
    ['../../../../etc/hosts', 1, 'there is no file "../../../../etc/hosts".'],
    ['/etc/hosts', 1, '"/etc/hosts" must be a path from the top of the repository.'],
  ])('%s, line %i', async (file, line, problem) => {
    expect(await claims(raw, { review: { findings: [{ file, line }] } })).toEqual(problem ? [`review.findings.file: ${problem}`] : [])
  })
})

describe('quoted', () => {
  const ticket = (...texts: string[]) => ({ ticket: { criteria: texts.map((text) => ({ text })) } })
  const quoted = (output: Record<string, unknown>) =>
    falseClaims({ checks: [{ kind: 'quoted', field: { text: 'ticket.criteria.text', output: 'ticket', path: ['criteria', 'text'] } }] } as unknown as WorkStage, output, {
      ticket: 'Fix the export\n- [ ] It saves a **CSV\n  file**, named `export.csv`.', worktree, changed: async () => [], handedOver: () => [], misplaced: () => Promise.resolve([]), history: [],
    })

  it('takes the words of the ticket, whatever their layout', async () => {
    expect(await quoted(ticket('It saves a CSV file, named export.csv.', 'saves a **CSV file**'))).toEqual([])
  })

  it('refuses what is not in the ticket', async () => {
    expect(await quoted(ticket('It saves a JSON file', ' '))).toEqual([
      expect.stringContaining('"It saves a JSON file", which isn\'t in the ticket'), expect.stringContaining('" ", which'),
    ])
  })
})

it('looks for files among those that were handed over', async () => {
  const output = { proof: { entries: [{ files: ['a.png', '.kiln-files/b.png'] }, { files: ['c.png'] }] } }
  expect(await claims({ handedOver: 'proof.entries.files' }, output, { handedOver: ['a.png', 'b.png'] })).toEqual([
    'proof.entries.files has "c.png", but there is no such file in .kiln-files/.',
  ])
})

it('says where a file to hand over is when it is in the wrong folder', async () => {
  const output = { proof: { files: ['a.png', 'app/.kiln-files/b.png', 'c.png'] } }
  const misplaced = ['app/.kiln-files/a.png', 'app/.kiln-files/b.png']
  expect(await claims({ handedOver: 'proof.files' }, output, { misplaced })).toEqual([
    expect.stringContaining('It is at "app/.kiln-files/a.png". Move it to .kiln-files/ at the top'),
    expect.stringContaining('It is at "app/.kiln-files/b.png". Move it to .kiln-files/ at the top'),
    'proof.files has "c.png", but there is no such file in .kiln-files/.',
  ])
})

it('names ten wrong things at most', async () => {
  const files = Array.from({ length: 13 }, (_, i) => `${i}.ts`)
  const wrong = await claims({ changed: 'change.files' }, { change: { files } })
  expect(wrong).toHaveLength(11)
  expect(wrong.at(-1)).toBe('And 3 more.')
})

it('tells the agent about each kind of check', () => {
  const all = [{ every: 'a.b', in: 'c.d' }, { changed: 'c.d' }, { exists: 'c.d', line: 'c.e' }, { handedOver: 'c.d' }]
  for (const raw of all) expect(describeCheck(parseCheck(raw))).toContain('`c.d`')
})

it('finds new, changed and deleted files, before and after they are committed', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-changed-'))
  const [copy, tree] = [path.join(dir, 'copy.git'), path.join(dir, 'tree')]
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
  git(dir, 'init', '--quiet', '--bare', copy)
  git(copy, 'worktree', 'add', '--quiet', '--orphan', '-b', 'main', tree)
  for (const name of ['same', 'edited', 'gone']) writeFileSync(path.join(tree, name), name)
  git(tree, 'add', '-A')
  git(tree, 'commit', '--quiet', '-m', 'start')
  const since = git(tree, 'rev-parse', 'HEAD')

  writeFileSync(path.join(tree, 'edited'), 'more')
  rmSync(path.join(tree, 'gone'))
  mkdirSync(path.join(tree, 'new'))
  writeFileSync(path.join(tree, 'new', 'ünï code.ts'), '')
  const expected = ['edited', 'gone', 'new/ünï code.ts']
  expect((await changedFiles(copy, tree, since)).sort()).toEqual(expected)
  git(tree, 'add', '-A')
  git(tree, 'commit', '--quiet', '-m', 'more')
  expect((await changedFiles(copy, tree, since)).sort()).toEqual(expected)
})
