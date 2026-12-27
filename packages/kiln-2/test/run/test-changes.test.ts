import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runGit } from '../../src/run/repos.js'
import { isTestFile, testChanges } from '../../src/run/test-changes.js'

/** Commits `before`, then `after`, and compares them. A file that `after` has as undefined is deleted. */
async function compare(before: Record<string, string>, after: Record<string, string | undefined>, commands?: string[]) {
  const repo = mkdtempSync(path.join(tmpdir(), 'kiln2-tests-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' }).trim()
  const save = (files: Record<string, string | undefined>) => {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(repo, name)
      mkdirSync(path.dirname(file), { recursive: true })
      if (text === undefined) rmSync(file)
      else writeFileSync(file, text)
    }
    git('add', '-A')
    git('commit', '--quiet', '--allow-empty', '-m', 'x')
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet')
  const [base, commit] = [save({ 'README.md': 'x', ...before }), save(after)]
  return testChanges((args) => runGit(repo, args), base, commit, commands)
}

const DATE_TEST = `import { it, expect } from 'vitest'

it('parses a date', () => {
  expect(parse('2026-01-02').year).toBe(2026)
  expect(parse('2026-01-02').day).toBe(2)
})

it('refuses text', () => {
  expect(() => parse('x')).toThrow()
})
`

describe('changes to the tests', () => {
  it('say nothing about new tests, new code and moved tests', async () => {
    expect(await compare({ 'src/date.ts': 'a\n', 'src/date.test.ts': DATE_TEST }, { 'src/date.ts': 'expect(b)\n', 'src/date.test.ts': `${DATE_TEST}\nit('more', () => {\n  expect(1).toBe(1)\n})\n` })).toBeUndefined()
    expect(await compare({ 'src/date.test.ts': DATE_TEST }, { 'src/date.test.ts': undefined, 'test/dates/date.test.ts': `// Moved.\n${DATE_TEST}` })).toBeUndefined()
    const [first, second] = [DATE_TEST.slice(0, DATE_TEST.indexOf("it('refuses")), DATE_TEST.slice(DATE_TEST.indexOf("it('refuses"))]
    expect(await compare({ 'src/date.test.ts': DATE_TEST }, { 'src/date.test.ts': first, 'src/text.test.ts': second })).toBeUndefined()
  })

  it('name a line that was removed or changed, with its old line number', async () => {
    const changed = DATE_TEST.replace("  expect(parse('2026-01-02').day).toBe(2)\n", '').replace('.toThrow()', '.toBeDefined()')
    expect(await compare({ 'src/date.test.ts': DATE_TEST }, { 'src/date.test.ts': changed })).toEqual({
      removed: [
        { file: 'src/date.test.ts', line: 5, text: "expect(parse('2026-01-02').day).toBe(2)" },
        { file: 'src/date.test.ts', line: 9, text: "expect(() => parse('x')).toThrow()" },
      ],
      skipped: [],
      checkFiles: [],
    })
  })

  it('name every test in a file that was deleted or is no test any more', async () => {
    const gone = await compare({ 'src/date.test.ts': DATE_TEST }, { 'src/date.test.ts': undefined })
    expect(gone?.removed.map(({ line }) => line)).toEqual([3, 4, 5, 8, 9])
    const hidden = await compare({ 'src/date.test.ts': DATE_TEST }, { 'src/date.test.ts': undefined, 'src/date.old.ts': DATE_TEST })
    expect(hidden?.removed).toHaveLength(5)
  })

  it('name a test that was switched off, once', async () => {
    const off = await compare({ 'src/date.test.ts': DATE_TEST }, { 'src/date.test.ts': DATE_TEST.replace("it('refuses", "it.skip('refuses") })
    expect(off).toEqual({ removed: [], skipped: [{ file: 'src/date.test.ts', line: 8, text: "it.skip('refuses text', () => {" }], checkFiles: [] })
    // Switching it on again is fine.
    expect(await compare({ 'a.test.ts': "it.skip('a', () => {})\n" }, { 'a.test.ts': "it('a', () => {})\n" })).toBeUndefined()
    // So is a comment about it, while putting the test in one isn't.
    expect(await compare({ 'a.test.ts': '' }, { 'a.test.ts': '// it.skip is not allowed\n' })).toBeUndefined()
    expect((await compare({ 'a.test.ts': "it('a', () => {})\n" }, { 'a.test.ts': "// it('a', () => {})\n" }))?.removed).toHaveLength(1)
  })

  it.each([
    ['tests/test_a.py', 'def test_a():\n    assert f() == 1\n', '@pytest.mark.skip\ndef test_a():\n    assert f() == 1\n'],
    ['a_test.go', 'func TestA(t *testing.T) {\n\tt.Error("x")\n}\n', 'func TestA(t *testing.T) {\n\tt.Skip()\n\tt.Error("x")\n}\n'],
    ['src/ATest.java', '@Test\nvoid a() { assertEquals(1, f()); }\n', '@Disabled\n@Test\nvoid a() { assertEquals(1, f()); }\n'],
    ['spec/a_spec.rb', "it 'adds' do\n  expect(f).to eq 1\nend\n", "xit 'adds' do\n  expect(f).to eq 1\nend\n"],
    ['src/lib.rs', '#[test]\nfn a() { assert_eq!(f(), 1); }\n', '#[test]\n#[ignore]\nfn a() { assert_eq!(f(), 1); }\n'],
  ])('work in %s', async (file, before, after) => {
    const off = await compare({ [file]: before }, { [file]: after })
    expect(off).toMatchObject({ removed: [], skipped: [{ file }] })
    expect((await compare({ [file]: before }, { [file]: undefined }))?.removed).toHaveLength(2)
  })

  it('name files that decide what is checked, and a package.json only for its scripts', async () => {
    const pkg = (test: string, version: string) => JSON.stringify({ version, scripts: { test } })
    expect(await compare({ 'package.json': pkg('vitest', '1') }, { 'package.json': pkg('vitest', '2') })).toBeUndefined()
    const changed = await compare(
      { 'package.json': pkg('vitest', '1'), 'scripts/check.sh': 'a' },
      { 'package.json': pkg('true', '1'), 'scripts/check.sh': 'b', 'vitest.config.ts': '', '.github/workflows/ci.yml': '', 'src/config.ts': '' },
      ['sh ./scripts/check.sh'],
    )
    expect(changed?.checkFiles).toEqual(['.github/workflows/ci.yml', 'package.json', 'scripts/check.sh', 'vitest.config.ts'])
  })

  it('name a snapshot that was written anew, and see through a file that is marked as binary', async () => {
    expect((await compare({ 'src/__snapshots__/a.test.ts.snap': 'one\n' }, { 'src/__snapshots__/a.test.ts.snap': 'two\n' }))?.removed).toEqual([{ file: 'src/__snapshots__/a.test.ts.snap' }])
    const marked = await compare({ 'src/date.test.ts': DATE_TEST, '.gitattributes': '*.test.ts binary\n' }, { 'src/date.test.ts': '' })
    expect(marked?.removed).toHaveLength(5)
  })

  it('look only at test files', () => {
    expect(['a.test.ts', 'a.spec.js', 'tests/a.py', 'x/test_a.py', 'a_test.go', 'FooTest.java', 'cypress/a.ts'].filter((name) => !isTestFile(name))).toEqual([])
    expect(['src/latest.ts', 'src/contest/a.ts', 'src/test.config.ts', 'attestation.go'].filter(isTestFile)).toEqual([])
  })
})
