import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { lockedVersions } from '../../src/run/lock-files.js'

function folder(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-locks-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), text)
  }
  return dir
}

it.each([
  ['package-lock.json', JSON.stringify({ packages: { '': { version: '9.9.9' }, 'node_modules/@a/lib': { version: '1.0.0' }, 'node_modules/x/node_modules/@a/lib': { version: '2.0.0' }, 'node_modules/y': { name: '@a/lib', version: '3.0.0' }, 'node_modules/own': { link: true, version: '1.0.0' } } }), '@a/lib', ['1.0.0', '2.0.0', '3.0.0']],
  ['npm-shrinkwrap.json', JSON.stringify({ dependencies: { lib: { version: '1.0.0' }, x: { version: '1.0.0', dependencies: { lib: { version: '2.0.0' } } } } }), 'lib', ['1.0.0', '2.0.0']],
  ['yarn.lock', '# yarn lockfile v1\n\n"@a/lib@^1.0.0", "@a/lib@^1.2.0":\n  version "1.2.3"\n  resolved "https://x"\n\nlib@^2:\n  version "2.0.0"\n', '@a/lib', ['1.2.3']],
  ['yarn.lock', '"lib@npm:^1.0.0":\n  version: 1.2.3\n  resolution: "lib@npm:1.2.3"\n\n"own@workspace:.":\n  version: 0.0.0-use.local\n', 'lib', ['1.2.3']],
  ['pnpm-lock.yaml', "lockfileVersion: '9.0'\n\npackages:\n\n  '@a/lib@1.2.3':\n    resolution: {integrity: x}\n\n  lib@2.0.0:\n    resolution: {}\n\nsnapshots:\n\n  '@a/lib@1.2.3(react@18.0.0)': {}\n", '@a/lib', ['1.2.3']],
  ['pnpm-lock.yaml', "lockfileVersion: 5.4\n\npackages:\n\n  /@a/lib/1.2.3_react@18.0.0:\n    resolution: {}\n", '@a/lib', ['1.2.3']],
  ['pnpm-lock.yaml', "lockfileVersion: '6.0'\n\npackages:\n\n  /@a/lib@1.2.3(react@18.0.0):\n    resolution: {}\n", '@a/lib', ['1.2.3']],
  ['poetry.lock', '[[package]]\nname = "my-lib"\nversion = "1.2.3"\ndescription = ""\n', 'My_Lib', ['1.2.3']],
  ['uv.lock', 'version = 1\n\n[[package]]\nname = "lib"\nversion = "1.2.3"\nsource = { registry = "x" }\n', 'lib', ['1.2.3']],
  ['Cargo.lock', '[[package]]\nname = "lib"\nversion = "1.2.3"\n\n[[package]]\nname = "lib"\nversion = "0.9.0"\n', 'lib', ['0.9.0', '1.2.3']],
  ['Gemfile.lock', 'GEM\n  specs:\n    lib (1.2.3)\n      other (>= 1.0)\n    other (2.0.0)\n\nDEPENDENCIES\n  lib (~> 1.0)\n', 'lib', ['1.2.3']],
  ['composer.lock', JSON.stringify({ packages: [{ name: 'a/lib', version: 'v1.2.3' }], 'packages-dev': [] }), 'a/lib', ['1.2.3']],
  ['go.mod', 'module example.com/app\n\ngo 1.22\n\nrequire example.com/one v1.0.0\n\nrequire (\n\texample.com/a/lib v1.2.3 // indirect\n)\n', 'example.com/a/lib', ['1.2.3']],
])('reads %s', (file, text, name, versions) => {
  const locked = lockedVersions(folder({ [file]: text }))
  expect(locked?.(name)).toEqual(versions)
  expect(locked?.('nothing')).toEqual([])
})

it('takes all lock files together, but not those of what is installed or behind a link', () => {
  const lock = (version: string) => JSON.stringify({ packages: { 'node_modules/lib': { version } } })
  const elsewhere = folder({ 'package-lock.json': lock('4.0.0') })
  const dir = folder({ 'package-lock.json': lock('1.0.0'), 'web/package-lock.json': lock('2.0.0'), 'node_modules/x/package-lock.json': lock('3.0.0') })
  symlinkSync(elsewhere, path.join(dir, 'linked'))
  expect(lockedVersions(dir)?.('lib')).toEqual(['1.0.0', '2.0.0'])
})

it("says nothing when it can't know all of them", () => {
  expect(lockedVersions(folder({ 'README.md': 'x' }))).toBeUndefined()
  expect(lockedVersions(folder({ 'package-lock.json': '{ broken', 'yarn.lock': 'lib@1:\n  version "1.0.0"\n' }))).toBeUndefined()
})
