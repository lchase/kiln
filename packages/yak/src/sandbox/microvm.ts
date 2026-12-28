import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { promisify } from 'node:util'
import type { SpawnedProcess, SpawnOptions as SdkSpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { DEFAULT_ALLOWED_DOMAINS } from '../adapters/sandbox-network.js'
import type { AgentLaunch, AgentSandbox, CommandChild, CommandLaunch, SandboxProvider } from './provider.js'
import { ShuruVm, type ShuruStartOptions } from './shuru-client.js'

const execFileAsync = promisify(execFile)

/** The derived checkpoint from `docs/microvm-sandbox-spike.md`: the official `claude-code` recipe plus
 * a non-root user, because Claude Code refuses `bypassPermissions` as root. */
export const MICROVM_DEFAULT_CHECKPOINT = 'kiln-agent'
export const MICROVM_USER = 'agent'
export const MICROVM_CLI_PATH = '/opt/claude-code/claude'
const GUEST_WORKDIR = '/work'
const GUEST_GITDIR = '/gitdir'
/** The mounted worktree is owned by the host user, not the guest's `agent`, so git would refuse it as
 * "dubious ownership". Trusting it applies inside the throwaway guest only. */
const GUEST_ENV = {
  HOME: `/home/${MICROVM_USER}`,
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'safe.directory',
  GIT_CONFIG_VALUE_0: '*',
}
/** Only the token for the Anthropic API crosses into the VM, and only as a proxy secret. */
const CREDENTIAL_ENV = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']
/** The SDK env vars the CLI needs. The host environment is never forwarded. */
const FORWARDED_ENV = /^CLAUDE_(CODE_ENTRYPOINT|AGENT_SDK_VERSION)$/

/** Fails with one message when this machine cannot run a microVM. Called when a workflow loads. */
export async function checkMicrovmAvailable(
  platform: string = process.platform,
  arch: string = process.arch,
  run: (bin: string, args: string[]) => Promise<unknown> = execFileAsync,
): Promise<void> {
  if (platform !== 'darwin' || arch !== 'arm64') {
    throw new Error(`sandbox: 'microvm' needs macOS on Apple Silicon (this is ${platform}/${arch})`)
  }
  try {
    await run('shuru', ['--version'])
  } catch {
    throw new Error(`sandbox: 'microvm' needs shuru on PATH: brew install superhq-ai/tap/shuru`)
  }
}

/** A linked worktree's `.git` is a file naming its private dir under the repo's common `.git`. Agents
 * edit the worktree but cannot write git state, so the common dir is mounted read-only; the host
 * commits. Returns the common dir and the host path the worktree's `.git` file points at.
 *
 * The worktree is writable by the agent, so its `.git` file is untrusted: a step could repoint it at
 * a forged directory and have the next step mount any host path. Only a repo that registered this very
 * worktree is accepted: the private dir must be `<common>/worktrees/<name>`, outside the worktree, and
 * git's back-reference in it (`gitdir`, which the agent cannot write) must name this worktree's `.git`.
 * Anything else throws and the step does not start. */
export function linkedWorktreeGit(cwd: string): { commonDir: string; gitdir: string } | undefined {
  const dotGit = path.join(cwd, '.git')
  if (!statSync(dotGit, { throwIfNoEntry: false })?.isFile()) return undefined
  const refuse = (why: string): never => {
    throw new Error(`sandbox: 'microvm' refused to mount the git directory for ${cwd}: ${why}`)
  }
  const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))
  if (!match) return refuse('its .git file has no gitdir line')
  const claimed = path.resolve(cwd, match[1]!.trim())
  let gitdir: string
  let backRef: string
  try {
    gitdir = realpathSync(claimed)
    backRef = realpathSync(readFileSync(path.join(gitdir, 'gitdir'), 'utf8').trim())
  } catch {
    return refuse('its .git file does not name a registered worktree')
  }
  const worktrees = path.dirname(gitdir)
  const commonDir = path.dirname(worktrees)
  const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep)
  if (path.basename(worktrees) !== 'worktrees') return refuse('its git dir is not <common>/worktrees/<name>')
  const realCwd = realpathSync(cwd)
  if (inside(gitdir, realCwd) || inside(commonDir, realCwd)) return refuse('its git dir is inside the worktree')
  if (backRef !== path.join(realCwd, '.git')) return refuse('that git dir belongs to another worktree')
  return { commonDir, gitdir }
}

/** Mounts must sit under the directory `shuru` runs in, so run it from the deepest directory that
 * contains every mounted path. */
export function commonRoot(paths: readonly string[]): string {
  const split = paths.map((p) => path.resolve(p).split(path.sep))
  let n = Math.min(...split.map((s) => s.length))
  for (let i = 0; i < n; i++) {
    if (split.some((s) => s[i] !== split[0]![i])) {
      n = i
      break
    }
  }
  return split[0]!.slice(0, n).join(path.sep) || path.sep
}

/** Pure of the VM: how the worktree, its git dir and any skill directories are mounted. */
export function planWorktree(
  cwd: string,
  skillMounts: readonly string[],
  /** Host skill directory to the copy under the shuru directory that stands in for it. */
  staged: ReadonlyMap<string, string> = new Map(),
  /** Never copied, because they can be big. So they have to be near the worktree. */
  readMounts: readonly string[] = [],
): { mounts: Record<string, string>; root: string; setup: string | undefined } {
  const git = linkedWorktreeGit(cwd)
  // A plain checkout's `.git` directory sits inside the writable mount, so the agent could plant hooks
  // or config that the host's git runs later. Only a linked worktree, whose git dir is mounted read-only, is allowed.
  if (!git && statSync(path.join(cwd, '.git'), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(
      `sandbox: 'microvm' needs a linked worktree (yak run --isolation worktree), not the checkout itself: ` +
        `${cwd}/.git would be writable by the agent`,
    )
  }
  const mounts: Record<string, string> = { [cwd]: `${GUEST_WORKDIR}:rw` }
  if (git) mounts[git.commonDir] = `${GUEST_GITDIR}:ro`
  for (const skill of skillMounts) mounts[staged.get(skill) ?? skill] = `${skill}:ro`
  for (const dir of readMounts) mounts[dir] = `${dir}:ro`
  return {
    mounts,
    root: commonRoot(Object.keys(mounts)),
    setup: git
      ? `mkdir -p ${shellQuote(path.dirname(git.commonDir))} && ln -s ${GUEST_GITDIR} ${shellQuote(git.commonDir)}`
      : undefined,
  }
}

export interface MicrovmPlan {
  start: ShuruStartOptions
  /** Setup run as root before the agent starts: makes the worktree's `.git` path resolve. */
  setup: string | undefined
}

/** Pure. Everything about how the VM is started, from the launch and the host environment. */
export function planMicrovm(
  launch: AgentLaunch,
  env: NodeJS.ProcessEnv,
  staged?: ReadonlyMap<string, string>,
): MicrovmPlan {
  const credential = CREDENTIAL_ENV.find((name) => env[name]?.trim())
  if (!credential) {
    throw new Error(
      `sandbox: 'microvm' has no Claude credential. Export CLAUDE_CODE_OAUTH_TOKEN (from \`claude setup-token\`) ` +
        `or ANTHROPIC_API_KEY. The macOS keychain login is not available inside the VM.`,
    )
  }
  const hosts = launch.allowedDomains ?? DEFAULT_ALLOWED_DOMAINS
  const { mounts, root, setup } = planWorktree(launch.cwd, launch.skillMounts, staged, launch.readMounts)
  return {
    start: {
      from: launch.image ?? MICROVM_DEFAULT_CHECKPOINT,
      allowNet: true,
      allowHostWrites: true,
      allowHosts: hosts,
      // The guest sees a placeholder. shuru's proxy swaps in the real value on requests to this host only.
      secrets: { [credential]: { from: credential, hosts: ['api.anthropic.com'] } },
      mounts,
      user: MICROVM_USER,
      cwd: root,
    },
    setup,
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** shuru only mounts directories under the one it runs in, and the skill directories (Kiln's own, a private
 * wrapper in the temp directory) usually sit elsewhere, which would push that directory up to `/`, where shuru
 * refuses to mount at all. So copy each outside skill directory under `root` and mount the copy at the original
 * path. A directory already under `root` is mounted as it is. */
export function stageSkills(
  root: string,
  skills: readonly string[],
  id: string = randomBytes(6).toString('hex'),
): { staged: Map<string, string>; cleanup: () => void } {
  const staged = new Map<string, string>()
  const base = path.join(root, '.yak', 'sandbox-skills', id)
  const cleanup = () => rmSync(base, { recursive: true, force: true })
  // A symlink is followed only into another configured skill directory (yak's wrapper is made of such links).
  // One that leaves them could expose any host file to the agent, so it fails the step.
  const allowed = skills.map((skill) => realpathSync(skill))
  try {
    skills.forEach((skill, i) => {
      if (skill === root || skill.startsWith(root + path.sep)) return
      const copy = path.join(base, String(i))
      copyTree(skill, copy, allowed, [])
      staged.set(skill, copy)
    })
  } catch (err) {
    cleanup()
    throw err
  }
  return { staged, cleanup }
}

/** Copies `src` to `dest`, following symlinks only where the target stays inside `allowed` (real paths). */
function copyTree(src: string, dest: string, allowed: readonly string[], onStack: string[]): void {
  const real = realpathSync(src)
  if (!allowed.some((dir) => real === dir || real.startsWith(dir + path.sep))) {
    throw new Error(
      `sandbox: 'microvm' will not copy ${src}: it resolves to ${real}, outside the configured skill directories`,
    )
  }
  const stat = statSync(src)
  if (stat.isDirectory()) {
    if (onStack.includes(real)) return
    mkdirSync(dest, { recursive: true })
    for (const name of readdirSync(src)) copyTree(path.join(src, name), path.join(dest, name), allowed, [...onStack, real])
  } else if (stat.isFile()) {
    mkdirSync(path.dirname(dest), { recursive: true })
    copyFileSync(src, dest)
  }
}

type ExitListener = (code: number | null, signal: NodeJS.Signals | null) => void

/** Gives the Agent SDK a `SpawnedProcess` backed by a process in the VM. shuru cannot close a guest
 * process's stdin, and the SDK closes stdin after the result and waits for the CLI to exit, so closing
 * stdin kills the guest process and that exit is reported as 0. */
export function vmSpawnedProcess(
  vm: Pick<ShuruVm, 'spawn'>,
  argv: string[],
  opts: { cwd: string; env: Record<string, string>; signal?: AbortSignal; onStderr?: (chunk: Buffer) => void },
): SpawnedProcess {
  const started = vm.spawn(argv, { cwd: opts.cwd, env: opts.env })
  const stdout = new PassThrough()
  const exitListeners: ExitListener[] = []
  const errorListeners: Array<(err: Error) => void> = []
  let exitCode: number | null = null
  let killed = false
  let stdinClosed = false

  const kill = () => {
    killed = true
    void started.then((p) => p.kill()).catch(() => {})
  }
  started.then(
    (proc) => {
      proc.stdout.pipe(stdout)
      if (opts.onStderr) proc.stderr.on('data', opts.onStderr)
      void proc.exited.then((code) => {
        exitCode = stdinClosed ? 0 : code
        for (const l of exitListeners) l(exitCode, null)
      })
    },
    (err: Error) => {
      stdout.end()
      for (const l of errorListeners) l(err)
    },
  )
  opts.signal?.addEventListener('abort', kill, { once: true })

  const stdin = new Writable({
    write(chunk: Buffer, _enc, cb) {
      started.then((p) => p.write(chunk)).then(() => cb(), cb)
    },
    final(cb) {
      stdinClosed = true
      kill()
      cb()
    },
  })

  const on = (event: string, listener: ExitListener | ((err: Error) => void)) => {
    if (event === 'exit') exitListeners.push(listener as ExitListener)
    else errorListeners.push(listener as (err: Error) => void)
  }
  return {
    stdin,
    stdout,
    get killed() {
      return killed
    },
    get exitCode() {
      return exitCode
    },
    kill: () => {
      kill()
      return true
    },
    on,
    once: on,
    off: () => {},
  } as SpawnedProcess
}

/** A command step in a VM. No credential, only the worktree is mounted, and no network unless hosts are named. */
export function microvmRunCommand(
  launch: CommandLaunch,
  start: (opts: ShuruStartOptions) => Promise<Pick<ShuruVm, 'run' | 'spawn' | 'stop'>> = ShuruVm.start,
): CommandChild {
  const child = new EventEmitter() as EventEmitter & CommandChild & { stdout: PassThrough; stderr: PassThrough }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let killRequested = false
  let kill: () => void = () => {
    killRequested = true
  }
  child.kill = () => {
    kill()
    return true
  }
  void (async () => {
    let vm: Awaited<ReturnType<typeof start>> | undefined
    try {
      const { mounts, root, setup } = planWorktree(launch.cwd, [])
      vm = await start({
        from: launch.image ?? MICROVM_DEFAULT_CHECKPOINT,
        allowHostWrites: true,
        ...(launch.allowedDomains?.length ? { allowNet: true, allowHosts: launch.allowedDomains } : {}),
        mounts,
        user: MICROVM_USER,
        cwd: root,
      })
      if (setup) {
        const r = await vm.run(['sh', '-c', setup], { user: 'root' })
        if (r.code !== 0) throw new Error(`microvm setup failed (${r.code}): ${r.output.trim()}`)
      }
      const proc = await vm.spawn(['sh', '-c', launch.run], {
        cwd: launch.subdir ? `${GUEST_WORKDIR}/${launch.subdir}` : GUEST_WORKDIR,
        env: { ...GUEST_ENV, ...launch.env },
      })
      kill = () => void proc.kill().catch(() => {})
      if (killRequested) kill()
      const ended = (s: PassThrough) => new Promise<void>((resolve) => s.once('end', () => resolve()))
      proc.stdout.pipe(child.stdout)
      proc.stderr.pipe(child.stderr)
      const [code] = await Promise.all([proc.exited, ended(child.stdout), ended(child.stderr)])
      child.emit('close', code, null)
    } catch (err) {
      child.stdout.end()
      child.stderr.end()
      child.emit('error', err as Error)
    } finally {
      await vm?.stop().catch(() => {})
    }
  })()
  return child
}

/** The local microVM sandbox: one shuru VM per agent step, booted from a checkpoint. */
export const microvmProvider: SandboxProvider = {
  id: 'microvm',
  runCommand: (launch) => microvmRunCommand(launch),
  async prepareAgent(launch: AgentLaunch): Promise<AgentSandbox> {
    const { staged, cleanup } = stageSkills(planWorktree(launch.cwd, []).root, launch.skillMounts)
    let vm: ShuruVm
    let plan: MicrovmPlan
    try {
      plan = planMicrovm(launch, process.env, staged)
      vm = await ShuruVm.start(plan.start)
    } catch (err) {
      cleanup()
      throw err
    }
    try {
      if (plan.setup) {
        const setup = await vm.run(['sh', '-c', plan.setup], { user: 'root' })
        if (setup.code !== 0) throw new Error(`microvm setup failed (${setup.code}): ${setup.output.trim()}`)
      }
    } catch (err) {
      await vm.stop()
      cleanup()
      throw err
    }
    return {
      spawn: (o: SdkSpawnOptions) => {
        const env: Record<string, string> = { ...GUEST_ENV }
        for (const [k, v] of Object.entries(o.env)) if (v !== undefined && FORWARDED_ENV.test(k)) env[k] = v
        // `o.command` is a host path and is dropped; only the portable CLI flags cross over.
        return vmSpawnedProcess(vm, [MICROVM_CLI_PATH, ...o.args], {
          cwd: GUEST_WORKDIR,
          env,
          signal: o.signal,
        })
      },
      teardown: async () => {
        await vm.stop()
        cleanup()
      },
    }
  },
}
