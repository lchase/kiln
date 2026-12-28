import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareSkillSearch } from '../../src/adapters/skill-dirs.js'
import {
  checkMicrovmAvailable,
  commonRoot,
  linkedWorktreeGit,
  microvmRunCommand,
  planMicrovm,
  planWorktree,
  stageSkills,
  vmSpawnedProcess,
} from '../../src/sandbox/microvm.js'
import type { ShuruProcess, ShuruVm } from '../../src/sandbox/shuru-client.js'

let root: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'microvm-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, stdio: 'ignore' })
}

/** A repo with one commit and a linked worktree, laid out the way Kiln does it (worktree under the checkout). */
function repoWithWorktree(): { repo: string; worktree: string } {
  const repo = path.join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(path.join(repo, 'a.txt'), 'a')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  const worktree = path.join(repo, '.wt', 'job')
  git(repo, 'worktree', 'add', '-q', '-b', 'job', worktree)
  return { repo, worktree }
}

describe('commonRoot', () => {
  it('is the deepest shared directory', () => {
    expect(commonRoot(['/a/b/c', '/a/b/d/e'])).toBe('/a/b')
    expect(commonRoot(['/a/b'])).toBe('/a/b')
    expect(commonRoot(['/x', '/y'])).toBe('/')
  })
})

describe('linkedWorktreeGit', () => {
  it('finds the common .git of a linked worktree', () => {
    const { repo, worktree } = repoWithWorktree()
    const found = linkedWorktreeGit(worktree)
    expect(found?.commonDir).toBe(path.join(repo, '.git'))
    expect(found?.gitdir.startsWith(path.join(repo, '.git', 'worktrees'))).toBe(true)
  })

  it('refuses a .git file repointed at a forged directory whose commondir names a host path', () => {
    const { worktree } = repoWithWorktree()
    const secret = path.join(root, 'secret')
    mkdirSync(secret)
    const fake = path.join(worktree, 'fake')
    mkdirSync(fake)
    writeFileSync(path.join(fake, 'commondir'), path.relative(fake, secret))
    writeFileSync(path.join(fake, 'gitdir'), path.join(worktree, '.git'))
    writeFileSync(path.join(worktree, '.git'), `gitdir: ${fake}\n`)
    expect(() => linkedWorktreeGit(worktree)).toThrow(/refused to mount/)
  })

  it('refuses a forged git dir inside a worktree that is itself named "worktrees"', () => {
    const cwd = path.join(root, 'worktrees')
    mkdirSync(path.join(cwd, 'x'), { recursive: true })
    writeFileSync(path.join(cwd, 'x', 'gitdir'), path.join(cwd, '.git'))
    writeFileSync(path.join(cwd, '.git'), `gitdir: ${path.join(cwd, 'x')}\n`)
    expect(() => linkedWorktreeGit(cwd)).toThrow(/inside the worktree/)
  })

  it('refuses a .git file that names another repo or another worktree', () => {
    const { worktree } = repoWithWorktree()
    const other = path.join(root, 'other')
    mkdirSync(other)
    git(other, 'init', '-q', '-b', 'main')
    writeFileSync(path.join(other, 'a'), 'a')
    git(other, 'add', '.')
    git(other, 'commit', '-q', '-m', 'init')
    const otherWt = path.join(other, '.wt')
    git(other, 'worktree', 'add', '-q', '-b', 'o', otherWt)
    const theirs = readFileSync(path.join(otherWt, '.git'), 'utf8')
    writeFileSync(path.join(worktree, '.git'), theirs)
    expect(() => linkedWorktreeGit(worktree)).toThrow(/belongs to another worktree/)
  })

  it('refuses a .git file with no gitdir line or a missing target', () => {
    const { worktree } = repoWithWorktree()
    writeFileSync(path.join(worktree, '.git'), 'nonsense\n')
    expect(() => linkedWorktreeGit(worktree)).toThrow(/no gitdir line/)
    writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(root, 'missing')}\n`)
    expect(() => linkedWorktreeGit(worktree)).toThrow(/does not name a registered worktree/)
  })

  it('is undefined for a plain checkout, where .git is a directory', () => {
    const { repo } = repoWithWorktree()
    expect(linkedWorktreeGit(repo)).toBeUndefined()
  })
})

describe('planMicrovm', () => {
  const env = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-test', SECRET_OTHER: 'nope' }

  it('refuses to start with no credential, naming how to get one', () => {
    expect(() => planMicrovm({ stepId: 's', cwd: root, skillMounts: [] }, {})).toThrow(/claude setup-token/)
  })

  it('passes the credential only as a secret for the Anthropic host, never as a value', () => {
    const plan = planMicrovm({ stepId: 's', cwd: root, skillMounts: [] }, env)
    expect(plan.start.secrets).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: { from: 'CLAUDE_CODE_OAUTH_TOKEN', hosts: ['api.anthropic.com'] },
    })
    expect(JSON.stringify(plan)).not.toContain('sk-ant-oat-test')
    expect(JSON.stringify(plan)).not.toContain('SECRET_OTHER')
  })

  it('falls back to ANTHROPIC_API_KEY', () => {
    const plan = planMicrovm({ stepId: 's', cwd: root, skillMounts: [] }, { ANTHROPIC_API_KEY: 'k' })
    expect(Object.keys(plan.start.secrets ?? {})).toEqual(['ANTHROPIC_API_KEY'])
  })

  it('defaults to the kiln-agent checkpoint, the Anthropic allowlist and a non-root user', () => {
    const { start } = planMicrovm({ stepId: 's', cwd: root, skillMounts: [] }, env)
    expect(start).toMatchObject({
      from: 'kiln-agent',
      allowNet: true,
      allowHosts: ['api.anthropic.com'],
      user: 'agent',
      mounts: { [root]: '/work:rw' },
    })
  })

  it('uses the step image and allowlist when given', () => {
    const { start } = planMicrovm(
      { stepId: 's', cwd: root, image: 'my-cp', allowedDomains: ['a.example.com'], skillMounts: [] },
      env,
    )
    expect(start.from).toBe('my-cp')
    expect(start.allowHosts).toEqual(['a.example.com'])
  })

  it('mounts a linked worktree writable and its common .git read-only, and links the host path', () => {
    const { repo, worktree } = repoWithWorktree()
    const plan = planMicrovm({ stepId: 's', cwd: worktree, skillMounts: [] }, env)
    expect(plan.start.mounts).toEqual({
      [worktree]: '/work:rw',
      [path.join(repo, '.git')]: '/gitdir:ro',
    })
    expect(plan.start.cwd).toBe(repo)
    expect(plan.setup).toBe(`mkdir -p '${repo}' && ln -s /gitdir '${path.join(repo, '.git')}'`)
  })

  it('refuses a plain checkout, whose .git directory would be writable by the agent', () => {
    const { repo } = repoWithWorktree()
    expect(() => planMicrovm({ stepId: 's', cwd: repo, skillMounts: [] }, env)).toThrow(/needs a linked worktree/)
  })

  it('mounts skill directories read-only at the same path and widens the shuru directory to hold them', () => {
    const skills = path.join(root, 'skills')
    const wt = path.join(root, 'wt')
    const plan = planMicrovm({ stepId: 's', cwd: wt, skillMounts: [skills] }, env)
    expect(plan.start.mounts?.[skills]).toBe(`${skills}:ro`)
    expect(plan.start.cwd).toBe(root)
    expect(plan.setup).toBeUndefined()
  })

  it('mounts other directories to read, and never writable', () => {
    const other = path.join(root, 'other')
    const plan = planMicrovm({ stepId: 's', cwd: path.join(root, 'wt'), skillMounts: [], readMounts: [other] }, env)
    expect(plan.start.mounts?.[other]).toBe(`${other}:ro`)
    expect(plan.start.cwd).toBe(root)
  })
})

describe('stageSkills', () => {
  /** A skill directory somewhere else on the machine, as Kiln's own skills and the private wrapper are. */
  function outsideSkill(): string {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'skills-outside-')))
    mkdirSync(path.join(dir, 'tdd'))
    writeFileSync(path.join(dir, 'tdd', 'SKILL.md'), 'skill')
    writeFileSync(path.join(dir, 'real.txt'), 'real')
    symlinkSync(path.join(dir, 'real.txt'), path.join(dir, 'link.txt'))
    return dir
  }

  it('copies a skill directory from outside the root under it, and removes the copy on cleanup', () => {
    const outside = outsideSkill()
    try {
      const { staged, cleanup } = stageSkills(root, [outside], 'id1')
      const copy = staged.get(outside)!
      expect(copy.startsWith(path.join(root, '.yak', 'sandbox-skills', 'id1'))).toBe(true)
      expect(readFileSync(path.join(copy, 'tdd', 'SKILL.md'), 'utf8')).toBe('skill')
      expect(readFileSync(path.join(copy, 'link.txt'), 'utf8')).toBe('real')
      cleanup()
      expect(existsSync(copy)).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('refuses a symlink that leaves the configured skill directories, and leaves nothing staged', () => {
    const outside = outsideSkill()
    const secret = realpathSync(mkdtempSync(path.join(tmpdir(), 'secret-')))
    writeFileSync(path.join(secret, 'id_rsa'), 'private key')
    symlinkSync(path.join(secret, 'id_rsa'), path.join(outside, 'leak.txt'))
    try {
      expect(() => stageSkills(root, [outside], 'id4')).toThrow(/outside the configured skill directories/)
      expect(existsSync(path.join(root, '.yak', 'sandbox-skills', 'id4'))).toBe(false)
    } finally {
      rmSync(outside, { recursive: true, force: true })
      rmSync(secret, { recursive: true, force: true })
    }
  })

  it('follows a link into another configured skill directory, as the skill wrapper does', () => {
    const a = outsideSkill()
    const wrapper = realpathSync(mkdtempSync(path.join(tmpdir(), 'wrapper-')))
    symlinkSync(path.join(a, 'tdd'), path.join(wrapper, 'tdd'))
    try {
      const { staged, cleanup } = stageSkills(root, [a, wrapper], 'id5')
      expect(readFileSync(path.join(staged.get(wrapper)!, 'tdd', 'SKILL.md'), 'utf8')).toBe('skill')
      cleanup()
    } finally {
      rmSync(a, { recursive: true, force: true })
      rmSync(wrapper, { recursive: true, force: true })
    }
  })

  it("stages what yak's own skill search hands the provider, wrapper links included", () => {
    const skills = realpathSync(mkdtempSync(path.join(tmpdir(), 'real-skills-')))
    mkdirSync(path.join(skills, 'tdd'))
    writeFileSync(path.join(skills, 'tdd', 'SKILL.md'), 'skill')
    const search = prepareSkillSearch([skills], undefined)
    try {
      expect(search.mountPaths.length).toBe(2)
      const { staged, cleanup } = stageSkills(root, search.mountPaths, 'id7')
      expect(staged.size).toBe(2)
      for (const copy of staged.values()) expect(existsSync(copy)).toBe(true)
      cleanup()
    } finally {
      search.cleanup()
      rmSync(skills, { recursive: true, force: true })
    }
  })

  it('does not loop on a link back to its own directory', () => {
    const a = outsideSkill()
    symlinkSync(a, path.join(a, 'self'))
    try {
      const { staged, cleanup } = stageSkills(root, [a], 'id6')
      expect(existsSync(path.join(staged.get(a)!, 'tdd', 'SKILL.md'))).toBe(true)
      cleanup()
    } finally {
      rmSync(a, { recursive: true, force: true })
    }
  })

  it('mounts a directory already under the root as it is', () => {
    const inside = path.join(root, 'skills')
    mkdirSync(inside)
    expect(stageSkills(root, [inside], 'id2').staged.size).toBe(0)
  })

  it('lets a skill outside the repo keep the shuru directory at the repo, not at /', () => {
    const { repo, worktree } = repoWithWorktree()
    const outside = outsideSkill()
    try {
      const unstaged = planWorktree(worktree, [outside])
      expect(unstaged.root).not.toBe(repo)
      const { staged, cleanup } = stageSkills(repo, [outside], 'id3')
      const plan = planWorktree(worktree, [outside], staged)
      expect(plan.root).toBe(repo)
      // The copy is mounted at the original path, which is what the skill wrapper refers to.
      expect(plan.mounts[staged.get(outside)!]).toBe(`${outside}:ro`)
      expect(plan.mounts[outside]).toBeUndefined()
      cleanup()
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('checkMicrovmAvailable', () => {
  it('rejects anything but macOS on Apple Silicon', async () => {
    await expect(checkMicrovmAvailable('linux', 'x64', async () => {})).rejects.toThrow(/Apple Silicon/)
    await expect(checkMicrovmAvailable('darwin', 'x64', async () => {})).rejects.toThrow(/Apple Silicon/)
  })

  it('asks for shuru when it is not on PATH', async () => {
    await expect(
      checkMicrovmAvailable('darwin', 'arm64', async () => {
        throw new Error('ENOENT')
      }),
    ).rejects.toThrow(/brew install superhq-ai\/tap\/shuru/)
  })

  it('passes when shuru runs', async () => {
    await expect(checkMicrovmAvailable('darwin', 'arm64', async () => {})).resolves.toBeUndefined()
  })
})

describe('vmSpawnedProcess', () => {
  function fakeProc() {
    let exit!: (code: number) => void
    const proc = {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exited: new Promise<number>((r) => (exit = r)),
      write: vi.fn(async () => {}),
      kill: vi.fn(async () => exit(143)),
    }
    return { proc, exit }
  }
  const launch = (f: ReturnType<typeof fakeProc>, extra = {}) => {
    const vm = { spawn: vi.fn(async () => f.proc as unknown as ShuruProcess) } as unknown as Pick<ShuruVm, 'spawn'>
    return { vm, p: vmSpawnedProcess(vm, ['claude', '--x'], { cwd: '/work', env: { HOME: '/h' }, ...extra }) }
  }

  it('starts the CLI in the guest with the given cwd and env', async () => {
    const f = fakeProc()
    const { vm } = launch(f)
    await Promise.resolve()
    expect(vm.spawn).toHaveBeenCalledWith(['claude', '--x'], { cwd: '/work', env: { HOME: '/h' } })
  })

  it('sends stdin writes to the guest and returns guest stdout', async () => {
    const f = fakeProc()
    const { p } = launch(f)
    const seen: string[] = []
    p.stdout.on('data', (d: Buffer) => seen.push(d.toString()))
    p.stdin.write('prompt\n')
    f.proc.stdout.write('reply\n')
    await new Promise((r) => setTimeout(r, 20))
    expect(f.proc.write).toHaveBeenCalledWith(Buffer.from('prompt\n'))
    expect(seen.join('')).toBe('reply\n')
  })

  it('reports the exit code of a process that ends by itself', async () => {
    const f = fakeProc()
    const { p } = launch(f)
    const exits: Array<number | null> = []
    p.on('exit', (code) => exits.push(code))
    await Promise.resolve()
    f.exit(2)
    await new Promise((r) => setTimeout(r, 10))
    expect(exits).toEqual([2])
    expect(p.exitCode).toBe(2)
  })

  it('treats closing stdin as the end of the step: kills the guest and reports exit 0', async () => {
    const f = fakeProc()
    const { p } = launch(f)
    const exits: Array<number | null> = []
    p.on('exit', (code) => exits.push(code))
    p.stdin.end()
    await new Promise((r) => setTimeout(r, 20))
    expect(f.proc.kill).toHaveBeenCalledTimes(1)
    expect(exits).toEqual([0])
    expect(p.killed).toBe(true)
  })

  it('kills the guest on abort', async () => {
    const f = fakeProc()
    const ac = new AbortController()
    launch(f, { signal: ac.signal })
    await Promise.resolve()
    ac.abort()
    await new Promise((r) => setTimeout(r, 10))
    expect(f.proc.kill).toHaveBeenCalledTimes(1)
  })

  it('surfaces a failed spawn as an error event and ends stdout', async () => {
    const vm = { spawn: vi.fn(async () => Promise.reject(new Error('vm gone'))) } as unknown as Pick<ShuruVm, 'spawn'>
    const p = vmSpawnedProcess(vm, ['claude'], { cwd: '/work', env: {} })
    const errors: Error[] = []
    p.on('error', (e) => errors.push(e))
    let ended = false
    p.stdout.on('end', () => (ended = true))
    p.stdout.resume()
    await new Promise((r) => setTimeout(r, 10))
    expect(errors.map((e) => e.message)).toEqual(['vm gone'])
    expect(ended).toBe(true)
  })
})

const GUEST_ENV = {
  HOME: '/home/agent',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'safe.directory',
  GIT_CONFIG_VALUE_0: '*',
}

describe('microvmRunCommand', () => {
  function fakeVm(opts: { code?: number; stdout?: string; stderr?: string; neverExit?: boolean } = {}) {
    let exit!: (code: number) => void
    const proc = {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exited: new Promise<number>((r) => (exit = r)),
      write: vi.fn(async () => {}),
      kill: vi.fn(async () => {
        // Like shuru: a killed process ends its streams and reports its exit.
        proc.stdout.end()
        proc.stderr.end()
        exit(143)
      }),
    }
    const vm = {
      run: vi.fn(async (_argv: string[], _o?: { user?: string }) => ({ code: 0, output: '' })),
      spawn: vi.fn(async (_argv: string[], _o?: unknown) => {
        queueMicrotask(() => {
          if (opts.stdout) proc.stdout.write(opts.stdout)
          if (opts.stderr) proc.stderr.write(opts.stderr)
          if (!opts.neverExit) {
            proc.stdout.end()
            proc.stderr.end()
            exit(opts.code ?? 0)
          }
        })
        return proc as unknown as ShuruProcess
      }),
      stop: vi.fn(async () => {}),
    }
    const start = vi.fn(async (_opts: Record<string, unknown>) => vm)
    return { vm, start, proc }
  }

  function collect(child: ReturnType<typeof microvmRunCommand>) {
    let out = ''
    let err = ''
    child.stdout?.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr?.on('data', (d: Buffer) => (err += d.toString()))
    return new Promise<{ out: string; err: string; code: number | null }>((resolve, reject) => {
      child.on('close', (code) => resolve({ out, err, code }))
      child.on('error', reject)
    })
  }

  it('runs the command in the worktree with no network and returns its output and exit code', async () => {
    const f = fakeVm({ stdout: 'ok\n', stderr: 'warn\n', code: 3 })
    const child = microvmRunCommand({ cwd: root, run: 'npm test' }, f.start as never)
    expect(await collect(child)).toEqual({ out: 'ok\n', err: 'warn\n', code: 3 })
    const startOpts = f.start.mock.calls[0]![0]
    expect(startOpts).toMatchObject({ from: 'kiln-agent', allowHostWrites: true, user: 'agent', mounts: { [root]: '/work:rw' } })
    expect(startOpts.allowNet).toBeUndefined()
    expect(startOpts.secrets).toBeUndefined()
    expect(f.vm.spawn).toHaveBeenCalledWith(['sh', '-c', 'npm test'], { cwd: '/work', env: GUEST_ENV })
    expect(f.vm.stop).toHaveBeenCalledTimes(1)
  })

  it('reaches only the hosts it is given, and still gets no credential', async () => {
    const f = fakeVm()
    await collect(microvmRunCommand({ cwd: root, run: 'npm ci', allowedDomains: ['registry.npmjs.org'] }, f.start as never))
    expect(f.start.mock.calls[0]![0]).toMatchObject({ allowNet: true, allowHosts: ['registry.npmjs.org'] })
    expect(f.start.mock.calls[0]![0].secrets).toBeUndefined()

    const none = fakeVm()
    await collect(microvmRunCommand({ cwd: root, run: 'ls', allowedDomains: [] }, none.start as never))
    expect(none.start.mock.calls[0]![0].allowNet).toBeUndefined()
  })

  it('uses the given checkpoint, subdirectory and per-item env', async () => {
    const f = fakeVm()
    const child = microvmRunCommand(
      { cwd: root, run: 'ls', subdir: 'pkg/a', image: 'repo-cp', env: { ITEM: '7' } },
      f.start as never,
    )
    await collect(child)
    expect(f.start.mock.calls[0]![0].from).toBe('repo-cp')
    expect(f.vm.spawn).toHaveBeenCalledWith(['sh', '-c', 'ls'], {
      cwd: '/work/pkg/a',
      env: { ...GUEST_ENV, ITEM: '7' },
    })
  })

  it('links the worktree git dir as root before running, and mounts it read-only', async () => {
    const { repo, worktree } = repoWithWorktree()
    const f = fakeVm()
    await collect(microvmRunCommand({ cwd: worktree, run: 'git status' }, f.start as never))
    expect(f.start.mock.calls[0]![0].mounts).toEqual({
      [worktree]: '/work:rw',
      [path.join(repo, '.git')]: '/gitdir:ro',
    })
    expect(f.vm.run).toHaveBeenCalledWith(['sh', '-c', expect.stringContaining('ln -s /gitdir')], { user: 'root' })
  })

  it('emits an error and still stops the VM when it cannot start', async () => {
    const start = vi.fn(async () => Promise.reject(new Error('no checkpoint')))
    await expect(collect(microvmRunCommand({ cwd: root, run: 'x' }, start as never))).rejects.toThrow('no checkpoint')
  })

  it('kills the guest process on kill, even when asked before the VM is up', async () => {
    const f = fakeVm({ neverExit: true })
    const child = microvmRunCommand({ cwd: root, run: 'sleep 99' }, f.start as never)
    child.kill('SIGTERM')
    const result = await collect(child).catch(() => undefined)
    expect(f.proc.kill).toHaveBeenCalledTimes(1)
    expect(result?.code).toBe(143)
    expect(f.vm.stop).toHaveBeenCalledTimes(1)
  })
})
