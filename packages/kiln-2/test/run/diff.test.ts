import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { changedFilesBetween, diffOf } from '../../src/run/diff.js'
import { runGit } from '../../src/run/repos.js'
import { around, linesOf } from '../../ui/lib/diff-view.js'

it('lists what changed and gives one file at a time, whatever the names and the repository say', async () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'kiln2-diff-'))
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: repo, encoding: 'utf8' }).trim()
  const save = (name: string, text: string | Buffer) => writeFileSync(path.join(repo, name), text)
  const commit = () => {
    git('add', '-A')
    git('commit', '--quiet', '-m', 'x')
    return git('rev-parse', 'HEAD')
  }
  const long = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join('')
  git('init', '--quiet')
  mkdirSync(path.join(repo, 'src'))
  save('src/a.ts', long)
  save('src/old.ts', `${long}moved\n`)
  save('gone.ts', 'gone\n')
  const base = commit()

  save('src/a.ts', long.replace('line 20\n', '-- 20\n++ more\n'))
  renameSync(path.join(repo, 'src/old.ts'), path.join(repo, 'src/new name.ts'))
  save('src/new name.ts', `${long}moved here\n`)
  rmSync(path.join(repo, 'gone.ts'))
  save(':(glob)*', 'odd\n')
  save('a.test.ts', 'it()\n')
  save('picture.png', Buffer.from([0, 1, 2, 0]))
  save('big.txt', 'x'.repeat(99).concat('\n').repeat(5000))
  // This may not hide the change.
  save('.gitattributes', '*.ts -diff\n')
  const newest = commit()

  const run = (args: string[]) => runGit(repo, args)
  const files = await changedFilesBetween(run, base, newest)
  const of = (name: string) => files.find((file) => file.name === name)!
  expect(files.at(-1)).toMatchObject({ name: 'a.test.ts', isTest: true })
  expect(files).toHaveLength(8)
  expect(of('src/a.ts')).toMatchObject({ status: 'changed', added: 2, removed: 1 })
  expect(of('src/new name.ts')).toMatchObject({ status: 'renamed', before: 'src/old.ts', added: 1, removed: 1 })
  expect(of('gone.ts')).toMatchObject({ status: 'deleted', removed: 1 })
  expect(of('picture.png')).toMatchObject({ status: 'added', isBinary: true })
  expect(await diffOf(run, base, newest, of('picture.png'))).toEqual({ text: '' })

  const lines = linesOf((await diffOf(run, base, newest, of('src/a.ts'))).text)
  expect(lines[0]!.kind).toBe('hunk')
  expect(lines.filter(({ kind }) => kind !== 'same').slice(1)).toEqual([
    { kind: 'removed', text: '-line 20' },
    { kind: 'added', text: '+-- 20', line: 20 },
    { kind: 'added', text: '+++ more', line: 21 },
  ])
  expect(lines.filter(({ kind }) => kind === 'same').map(({ line }) => line)).toEqual([17, 18, 19, 22, 23, 24])
  expect((await diffOf(run, base, newest, of('src/new name.ts'))).text).toMatch(/-moved\n\+moved here/)
  expect((await diffOf(run, base, newest, of(':(glob)*'))).text).toBe('@@ -0,0 +1 @@\n+odd')
  const big = await diffOf(run, base, newest, of('big.txt'))
  expect(big.isCut).toBe(true)
  expect(big.text.length).toBeLessThanOrEqual(400_000)
})

it('shows a line with what the diff has around it, from its own part of the file', () => {
  const lines = linesOf(['@@ -1,2 +1,2 @@', ' a', '-b', '+c', '@@ -20,3 +20,4 @@', ' d', '+e', ' f', ' g'].join('\n'))
  expect(around(lines, 2).map(({ text }) => text.trim().slice(-1))).toEqual(['a', 'b', 'c'])
  expect(around(lines, 21).map(({ line }) => line)).toEqual([20, 21, 22])
  expect(around(lines, 22, 1).map(({ line }) => line)).toEqual([21, 22, 23])
  expect(around(lines, 10)).toEqual([])
})
