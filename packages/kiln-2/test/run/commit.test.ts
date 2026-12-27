import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { changedFiles, commitAll, misplacedFiles, restoreGitFile } from '../../src/run/commit.js'

const AUTHOR = { name: 'Ann', email: 'ann@example.com' }

describe('commits of what an agent wrote', () => {
  let dir: string
  let copy: string
  let worktree: string
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(worktree, name)), { recursive: true })
    writeFileSync(path.join(worktree, name), text)
  }
  const commit = (message = 'build: Fix export') => commitAll(copy, worktree, message, AUTHOR)
  /** Leaves a file when it runs. */
  const trap = () => path.join(dir, 'trap.sh')
  const wasRun = () => existsSync(path.join(dir, 'RAN'))

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kiln2-commit-'))
    copy = path.join(dir, 'repo.git')
    worktree = path.join(dir, 'worktree')
    const start = path.join(dir, 'start')
    mkdirSync(start)
    git(start, 'init', '--quiet')
    writeFileSync(path.join(start, 'a.txt'), 'one\n')
    writeFileSync(path.join(start, '.gitignore'), 'out/\n')
    git(start, 'add', '-A')
    git(start, 'commit', '--quiet', '-m', 'start')
    git(dir, 'clone', '--quiet', '--bare', start, copy)
    git(copy, 'worktree', 'add', '--quiet', '-b', 'kiln2/1', worktree)
    writeFileSync(trap(), `#!/bin/sh\ntouch ${path.join(dir, 'RAN')}\ncat\n`, { mode: 0o755 })
  })

  it('holds changed, new and deleted files, but nothing ignored', async () => {
    const before = git(copy, 'rev-parse', 'kiln2/1')
    expect(await commit()).toBe(before)

    write('a.txt', 'two\n')
    write('src/new.ts', 'x\n')
    write('out/big', 'x\n')
    const after = await commit()
    expect(git(copy, 'rev-parse', 'kiln2/1')).toBe(after)
    expect(git(copy, 'show', '--format=%an %ae %s', '--name-only', after).split('\n')).toEqual(['Ann ann@example.com build: Fix export', '', 'a.txt', 'src/new.ts'])
    rmSync(path.join(worktree, 'a.txt'))
    await commit()
    expect(git(copy, 'ls-tree', '--name-only', '-r', 'kiln2/1').split('\n')).toEqual(['.gitignore', 'src/new.ts'])
    expect(await commit()).toBe(git(copy, 'rev-parse', 'kiln2/1'))
  })

  it('leaves out files to hand over, in whatever folder they are', async () => {
    const before = git(copy, 'rev-parse', 'kiln2/1')
    for (const name of ['.kiln-files/top.png', 'app/.kiln-files/a.png', 'app/src/.kiln-files/deep/b.mjs']) write(name, 'x\n')
    expect((await misplacedFiles(copy, worktree)).sort()).toEqual(['app/.kiln-files/a.png', 'app/src/.kiln-files/deep/b.mjs'])
    expect(await changedFiles(copy, worktree, before)).toEqual([])
    expect(await commit()).toBe(before)
    expect(existsSync(path.join(worktree, 'app', '.kiln-files'))).toBe(false)

    write('app/.kiln-files/a.png', 'x\n')
    write('app/new.ts', 'x\n')
    expect(await changedFiles(copy, worktree, before)).toEqual(['app/new.ts'])
    expect(git(copy, 'show', '--format=', '--name-only', await commit())).toBe('app/new.ts')
    expect(existsSync(path.join(worktree, 'app', '.kiln-files'))).toBe(false)
  })

  it.each([
    ['another repository', () => {
      const own = path.join(dir, 'forged')
      git(dir, 'init', '--quiet', own)
      git(own, 'config', 'filter.x.clean', trap())
      git(own, 'config', 'core.fsmonitor', trap())
      git(own, 'config', 'core.hooksPath', dir)
      rmSync(path.join(worktree, '.git'))
      writeFileSync(path.join(worktree, '.git'), `gitdir: ${own}/.git\n`)
    }],
    ['a folder with its own settings', () => {
      rmSync(path.join(worktree, '.git'))
      git(worktree, 'init', '--quiet')
      git(worktree, 'config', 'filter.x.clean', trap())
      git(worktree, 'config', 'core.fsmonitor', trap())
    }],
    ['a link to a file outside', () => {
      rmSync(path.join(worktree, '.git'))
      symlinkSync(trap(), path.join(worktree, '.git'))
    }],
    ['nothing', () => rmSync(path.join(worktree, '.git'))],
  ])('ignores that `.git` now names %s, and puts it back', async (_, change) => {
    const link = readFileSync(path.join(worktree, '.git'), 'utf8')
    const script = readFileSync(trap(), 'utf8')
    change()
    write('.gitattributes', '* filter=x\n')
    write('a.txt', 'two\n')
    const after = await commit()
    expect(git(copy, 'show', `${after}:a.txt`)).toBe('two')
    expect(readFileSync(path.join(worktree, '.git'), 'utf8')).toBe(link)
    expect(readFileSync(trap(), 'utf8')).toBe(script)
    expect(wasRun()).toBe(false)
  })

  it('never goes into a repository that an agent left in the worktree', async () => {
    const inner = path.join(worktree, 'lib')
    mkdirSync(inner)
    git(inner, 'init', '--quiet')
    write('lib/f', 'one\n')
    write('lib/.gitattributes', '* filter=x\n')
    git(inner, 'add', '-A')
    git(inner, 'commit', '--quiet', '-m', 'inner')
    git(inner, 'config', 'filter.x.clean', trap())
    write('lib/f', 'two\n')
    await expect(commit()).rejects.toThrow('there is another git repository in lib')

    // The same once git knows it, as it does a submodule.
    git(copy, `--work-tree=${worktree}`, `--git-dir=${path.join(copy, 'worktrees', 'worktree')}`, 'update-index', '--add', '--cacheinfo', `160000,${git(inner, 'rev-parse', 'HEAD')},lib`)
    await expect(commit()).rejects.toThrow('there is another git repository in lib')
    expect(wasRun()).toBe(false)
    rmSync(path.join(inner, '.git'), { recursive: true })
    await commit()
  })

  it('leaves your own git settings and hooks out of it', async () => {
    const config = path.join(dir, 'gitconfig')
    git(dir, 'config', '--file', config, 'filter.x.clean', trap())
    git(dir, 'config', '--file', config, 'core.hooksPath', path.join(dir, 'hooks'))
    mkdirSync(path.join(dir, 'hooks'))
    writeFileSync(path.join(dir, 'hooks', 'post-commit'), readFileSync(trap()), { mode: 0o755 })
    const before = process.env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_GLOBAL = config
    try {
      write('.gitattributes', '* filter=x\n')
      await commit()
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = before
    }
    expect(wasRun()).toBe(false)
  })

  it('goes on after git was cut off while it committed', async () => {
    writeFileSync(path.join(copy, 'worktrees', 'worktree', 'index.lock'), '')
    writeFileSync(path.join(copy, 'refs', 'heads', 'kiln2', '1.lock'), '')
    write('a.txt', 'two\n')
    expect(git(copy, 'show', `${await commit()}:a.txt`)).toBe('two')
  })

  it('stops a git that a killed Kiln left behind, and no other', async () => {
    const place = `--git-dir=${path.join(copy, 'worktrees', 'worktree')}`
    // It has no lock yet.
    const start = (dirOption: string) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', dirOption, 'add'], { stdio: 'ignore' })
    const [left, other] = [start(place), start(`${place}1`)]
    try {
      const ended = new Promise((resolve) => left.once('exit', resolve))
      write('a.txt', 'two\n')
      await commit()
      await ended
      expect(other.exitCode ?? other.signalCode).toBeNull()
    } finally {
      left.kill('SIGKILL')
      other.kill('SIGKILL')
    }
  })

  it('refuses a folder that is not one of its worktrees', () => {
    expect(() => restoreGitFile(copy, dir)).toThrow(/doesn't know the worktree/)
  })
})
