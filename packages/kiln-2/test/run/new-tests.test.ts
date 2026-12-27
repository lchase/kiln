import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { findOldCode, judge, putBack, runsTests, type OldCode } from '../../src/run/new-tests.js'
import { runGit } from '../../src/run/repos.js'

type Files = Record<string, string | undefined>

/** Commits `before`, then `after`. A file that `after` has as undefined is deleted. */
async function change(before: Files, after: Files) {
  const repo = mkdtempSync(path.join(tmpdir(), 'kiln2-old-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' }).trim()
  const save = (files: Files) => {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(repo, name)
      mkdirSync(path.dirname(file), { recursive: true })
      if (text === undefined) rmSync(file)
      else writeFileSync(file, text)
    }
    git('add', '-A')
    git('commit', '--quiet', '-m', 'x')
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet')
  const [base, commit] = [save({ 'README.md': 'x', ...before }), save(after)]
  const run = (args: string[]) => runGit(repo, args)
  return { repo, base, run, old: await findOldCode(run, base, commit) }
}

describe('the old code', () => {
  it('has the code as it was, with the tests, settings and packages as they are now', async () => {
    const { repo, base, run, old } = await change(
      { 'src/a.ts': 'old', 'src/gone.ts': 'gone', 'src/[b].ts': 'old', 'src/b.ts': 'same', 'package.json': '{}', 'src/a.test.ts': 'old' },
      { 'src/a.ts': 'new', 'src/gone.ts': undefined, 'src/[b].ts': 'new', 'src/deep/new file.ts': 'new', 'package.json': '{"a":1}', 'vitest.config.ts': 'x', 'src/a.test.ts': 'old\nnew', 'README.md': 'y' },
    )
    expect(old).toEqual({ added: ['src/deep/new file.ts'], changed: ['src/[b].ts', 'src/a.ts', 'src/gone.ts'], tests: ['src/a.test.ts'], keepsOthers: true })
    await putBack(run, base, old as OldCode)
    const read = (name: string) => (existsSync(path.join(repo, name)) ? readFileSync(path.join(repo, name), 'utf8') : undefined)
    expect(['src/a.ts', 'src/gone.ts', 'src/[b].ts', 'src/b.ts', 'src/deep/new file.ts', 'package.json', 'src/a.test.ts', 'vitest.config.ts'].map(read)).toEqual(['old', 'gone', 'old', 'same', undefined, '{"a":1}', 'old\nnew', 'x'])
  })

  it('knows the files with tests from other files that stay', async () => {
    const keeps = async (after: Files) => (await change({ 'a.ts': 'old', 'test/old.test.ts': 'x' }, { 'a.ts': 'new', 'test/a.test.ts': 'one\ntwo\nthree', ...after })).old
    expect(await keeps({ 'test/old.test.ts': undefined, 'README.md': 'y' })).toMatchObject({ tests: ['test/a.test.ts'], keepsOthers: false })
    for (const name of ['test/helper.ts', 'test/__snapshots__/a.test.ts.snap', 'package.json', 'vitest.config.ts']) expect(await keeps({ [name]: 'x' })).toMatchObject({ tests: ['test/a.test.ts'], keepsOthers: true })
  })

  it('is not needed when no test is new, or nothing but tests', async () => {
    const test = 'one\ntwo\nthree\nfour\n'
    expect((await change({ 'a.test.ts': test }, { 'a.ts': 'x', 'a.test.ts': undefined, 'test/b.test.ts': test })).old).toEqual({ result: 'none' })
    expect((await change({ 'a.test.ts': test }, { 'a.ts': 'x', 'a.test.ts': 'one\n' })).old).toEqual({ result: 'none' })
    // Its tests can be inside the code.
    expect((await change({}, { 'src/lib.rs': '#[test]' })).old).toEqual({ result: 'none' })
    expect((await change({}, { 'a.test.ts': test, 'NOTES.md': 'x' })).old).toEqual({ result: 'only_tests' })
    expect((await change({}, { 'NOTES.md': 'x' })).old).toBeUndefined()
  })
})

describe('what the new tests show', () => {
  const ran = (exitCode: number, command = 'npm test') => ({ command, exitCode, output: '' })

  it('goes by the checks that run tests', () => {
    expect(judge([ran(1, 'npm run build'), ran(1)])).toEqual({ result: 'proven', results: [ran(1)] })
    expect(judge([ran(1, 'npm run build'), ran(0)]).result).toBe('unproven')
    expect(judge([ran(0), ran(1, 'npx vitest run')]).result).toBe('proven')
    expect(judge([ran(127)]).result).toBe('unknown')
    expect(judge([ran(1, 'npm ci; make test')], ['npm ci', 'make test']).result).toBe('unknown')
  })

  it('knows a command that runs tests', () => {
    expect(['npm test', 'npm run test:unit', 'pytest -q', 'go test ./...', 'npx vitest run', 'mvn verify', 'bundle exec rspec'].every(runsTests)).toBe(true)
    expect(['npm run build', 'npm run lint', 'tsc -p tsconfig.test.json', 'npm run typecheck:tests'].some(runsTests)).toBe(false)
  })
})
