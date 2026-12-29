import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { unfairChanges } from '../../src/run/same-behavior.js'

/** What is wrong with one file that was `before` and is `after` now. Undefined stands for a file that isn't there. */
function change(name: string, before: string | undefined, after: string | undefined) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-same-'))
  mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
  if (after !== undefined) writeFileSync(path.join(dir, name), after)
  return unfairChanges([name], dir, () => (before === undefined ? Promise.reject(new Error('gone')) : Promise.resolve(before)))
}

it.each([
  ['src/a.ts', 'let a = 1\n', 'const a = 1\n'],
  ['src/a.ts', 'let a = 1 // NOSONAR\n', 'const a = 1 // NOSONAR\n'],
  ['src/a.ts', 'let a = 1 // NOSONAR\n', 'const a = 1\n'],
  ['src/gone.ts', 'x\n', undefined],
  ['src/new.ts', undefined, 'x\n'],
  // Rust has its tests beside the code.
  ['src/lib.rs', 'fn a() {}\n', 'fn b() {}\n'],
])('takes a fair change to %s', async (name, before, after) => {
  expect(await change(name, before, after)).toEqual([])
})

it.each(['src/a.test.ts', 'test/helper.ts', 'src/test/java/ATest.java'])('refuses a change to the test %s', async (name) => {
  expect(await change(name, 'a\n', 'b\n')).toEqual([expect.stringContaining(`You changed ${name}, which belongs to the tests`)])
})

it.each(['sonar-project.properties', '.sonarcloud.properties', 'web/.eslintrc.json', '.github/workflows/ci.yml', 'vitest.config.ts'])('refuses a change to what is checked in %s', async (name) => {
  expect(await change(name, 'a\n', 'b\n')).toEqual([expect.stringContaining('decides what is checked')])
})

it.each([
  'int a = 1; // NOSONAR', '@SuppressWarnings("java:S1128")', '// eslint-disable-next-line sonarjs/no-dead-store', '/* eslint-disable */', '#pragma warning disable S1128', 'x = 1  # noqa: F401',
  '// @ts-expect-error', '#[allow(dead_code)]', '<sonar.exclusions>src/**</sonar.exclusions>', '[SuppressMessage("Sonar", "S1128")]',
])('refuses to hide a finding with %s', async (line) => {
  expect(await change('src/a.txt', 'a\n', `a\n${line}\n`)).toEqual([expect.stringContaining('now tells a tool to ignore something')])
})
