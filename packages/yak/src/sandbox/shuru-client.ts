import { spawn as spawnProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'

/** A small Node client for `shuru run --stdio`: JSON-RPC 2.0, one JSON object per line, over the
 * child's stdin and stdout. It replaces `@superhq/shuru`, which only runs under Bun. The shape
 * (methods `spawn`, `input`, `kill`; notifications `ready`, `output`, `exit`) follows that SDK's
 * source, shuru 0.13. Closing the child's stdin shuts the VM down. */

export const SHURU_READY_TIMEOUT_MS = 30_000
export const SHURU_STOP_TIMEOUT_MS = 5_000

export interface ShuruStartOptions {
  /** Checkpoint to boot from. */
  from?: string
  allowNet?: boolean
  /** IPv4 address of the DNS server for guest queries. shuru uses 8.8.8.8, which can't resolve names that only a VPN's DNS knows. */
  dnsResolver?: string
  /** The VM's disk in MB. shuru refuses to start from a checkpoint that was made with a bigger disk than this, and its own default is 4096. */
  diskSizeMb?: number
  /** The VM's memory in MB. shuru's own default is 2048, which a JavaScript build or a test run can outgrow. */
  memoryMb?: number
  /** The VM's CPU cores. shuru's own default is 2. */
  cpus?: number
  allowHostWrites?: boolean
  /** Egress allowlist; needs `allowNet`. */
  allowHosts?: string[]
  /** Guest env name to `{ from: host env name, hosts }`. The guest holds a placeholder. */
  secrets?: Record<string, { from: string; hosts: string[] }>
  /** Host path to guest path with an optional `:ro` or `:rw` suffix. */
  mounts?: Record<string, string>
  /** Commands run as this guest user unless a call overrides it. */
  user?: string
  /** The `shuru` binary. Tests point this at a fake. */
  bin?: string
  /** Working directory for the `shuru` process; mounts must sit under it. */
  cwd?: string
  readyTimeoutMs?: number
}

/** What Kiln sets from `sandbox` in its config, so that no step has to carry it. A value that is not a positive number is left out. */
export function sandboxFromEnv(env: NodeJS.ProcessEnv): Pick<ShuruStartOptions, 'dnsResolver' | 'diskSizeMb' | 'memoryMb' | 'cpus'> {
  const positive = (name: string) => {
    const value = Number.parseInt(env[name] ?? '', 10)
    return value > 0 ? value : undefined
  }
  const dnsResolver = env.YAK_DNS_RESOLVER
  const [diskSizeMb, memoryMb, cpus] = [positive('YAK_DISK_SIZE_MB'), positive('YAK_MEMORY_MB'), positive('YAK_CPUS')]
  return {
    ...(dnsResolver ? { dnsResolver } : {}),
    ...(diskSizeMb ? { diskSizeMb } : {}),
    ...(memoryMb ? { memoryMb } : {}),
    ...(cpus ? { cpus } : {}),
  }
}

/** Pure. Mirrors the flags the SDK builds. */
export function buildShuruArgs(opts: ShuruStartOptions): string[] {
  const args = ['run', '--stdio']
  if (opts.from) args.push('--from', opts.from)
  if (opts.allowNet) args.push('--allow-net')
  if (opts.dnsResolver) args.push('--dns-resolver', opts.dnsResolver)
  if (opts.diskSizeMb) args.push('--disk-size', String(opts.diskSizeMb))
  if (opts.memoryMb) args.push('--memory', String(opts.memoryMb))
  if (opts.cpus) args.push('--cpus', String(opts.cpus))
  if (opts.allowHostWrites) args.push('--allow-host-writes')
  if (opts.user) args.push('--user', opts.user)
  for (const [name, secret] of Object.entries(opts.secrets ?? {})) {
    args.push('--secret', `${name}=${secret.from}@${secret.hosts.join(',')}`)
  }
  for (const host of opts.allowHosts ?? []) args.push('--allow-host', host)
  for (const [host, guest] of Object.entries(opts.mounts ?? {})) args.push('--mount', `${host}:${guest}`)
  return args
}

export interface ShuruSpawnOptions {
  cwd?: string
  env?: Record<string, string>
  user?: string
}

export interface ShuruProcess {
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  /** Resolves once the data reached the VM. */
  write(data: Buffer | string): Promise<void>
  kill(): Promise<void>
  /** Resolves with the exit code. */
  readonly exited: Promise<number>
}

interface Pending {
  /** Runs inside the dispatch of the reply, before any later line in the same chunk (a fast process
   * can send `output` and `exit` right behind its `spawn` reply). */
  onResult?(result: unknown): void
  resolve(result: unknown): void
  reject(err: Error): void
}

interface Handlers {
  stdout: PassThrough
  stderr: PassThrough
  exit(code: number): void
}

export class ShuruVm {
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private readonly procs = new Map<string, Handlers>()
  private stderrTail = ''
  private dead = false

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {}

  static async start(opts: ShuruStartOptions): Promise<ShuruVm> {
    const bin = opts.bin ?? 'shuru'
    const child = spawnProcess(bin, buildShuruArgs({ ...sandboxFromEnv(process.env), ...opts }), {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    })
    const vm = new ShuruVm(child)
    await vm.ready(opts.readyTimeoutMs ?? SHURU_READY_TIMEOUT_MS)
    return vm
  }

  private ready(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.child.kill()
        reject(new Error(`shuru: not ready within ${timeoutMs}ms${this.tail()}`))
      }, timeoutMs)
      const fail = (err: Error) => {
        clearTimeout(timer)
        reject(err)
      }
      this.child.once('error', (err) => fail(new Error(`shuru failed to start: ${err.message}`)))
      this.child.stderr.on('data', (d: Buffer) => {
        this.stderrTail = (this.stderrTail + d.toString()).slice(-400)
      })
      createInterface({ input: this.child.stdout }).on('line', (line) => {
        const msg = parseLine(line)
        if (msg?.method === 'ready') {
          clearTimeout(timer)
          resolve()
        } else if (msg) this.dispatch(msg)
      })
      this.child.once('close', () => {
        this.dead = true
        const err = new Error(`shuru exited unexpectedly${this.tail()}`)
        fail(err)
        for (const p of this.pending.values()) p.reject(err)
        this.pending.clear()
        for (const h of this.procs.values()) {
          h.stdout.end()
          h.stderr.end()
          h.exit(1)
        }
        this.procs.clear()
      })
    })
  }

  private tail(): string {
    const t = this.stderrTail.trim()
    return t ? `: ${t}` : ''
  }

  private dispatch(msg: RpcMessage): void {
    const params = msg.params ?? {}
    if (msg.method === 'output') {
      const h = this.procs.get(String(params.pid))
      if (!h) return
      const data = Buffer.from(String(params.data), 'base64')
      ;(params.stream === 'stderr' ? h.stderr : h.stdout).write(data)
    } else if (msg.method === 'exit') {
      const pid = String(params.pid)
      const h = this.procs.get(pid)
      if (!h) return
      this.procs.delete(pid)
      h.stdout.end()
      h.stderr.end()
      h.exit(Number(params.code))
    } else if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else {
        p.onResult?.(msg.result)
        p.resolve(msg.result)
      }
    }
  }

  private send(
    method: string,
    params: Record<string, unknown>,
    onResult?: (result: unknown) => void,
  ): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error(`shuru is not running${this.tail()}`))
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { ...(onResult ? { onResult } : {}), resolve, reject })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  async spawn(argv: string[], opts: ShuruSpawnOptions = {}): Promise<ShuruProcess> {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let onExit!: (code: number) => void
    const exited = new Promise<number>((resolve) => (onExit = resolve))
    let pid = ''
    await this.send('spawn', { argv, cwd: opts.cwd, env: opts.env, user: opts.user }, (result) => {
      pid = String((result as { pid: string }).pid)
      this.procs.set(pid, { stdout, stderr, exit: onExit })
    })
    return {
      stdout,
      stderr,
      exited,
      write: async (data) => {
        await this.send('input', { pid, data: Buffer.from(data).toString('base64') })
      },
      kill: async () => {
        await this.send('kill', { pid })
      },
    }
  }

  /** Run to completion, for setup commands. */
  async run(argv: string[], opts: ShuruSpawnOptions = {}): Promise<{ code: number; output: string }> {
    const proc = await this.spawn(argv, opts)
    let output = ''
    proc.stdout.on('data', (d: Buffer) => (output += d.toString()))
    proc.stderr.on('data', (d: Buffer) => (output += d.toString()))
    // Exit can arrive before the streams have delivered their last data, so wait for both to end.
    const ended = (stream: PassThrough) => new Promise<void>((resolve) => stream.once('end', () => resolve()))
    const [code] = await Promise.all([proc.exited, ended(proc.stdout), ended(proc.stderr)])
    return { code, output }
  }

  /** Close stdin so the VM shuts down; kill it if it does not within the grace period. */
  async stop(): Promise<void> {
    if (this.dead) return
    const closed = new Promise<void>((resolve) => this.child.once('close', () => resolve()))
    this.child.stdin.end()
    const timer = setTimeout(() => this.child.kill(), SHURU_STOP_TIMEOUT_MS)
    await closed
    clearTimeout(timer)
  }
}

interface RpcMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { message: string }
}

function parseLine(line: string): RpcMessage | undefined {
  if (!line.trim()) return undefined
  try {
    return JSON.parse(line) as RpcMessage
  } catch {
    return undefined
  }
}
