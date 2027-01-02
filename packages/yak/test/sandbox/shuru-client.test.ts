import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { buildShuruArgs, sandboxFromEnv, ShuruVm } from '../../src/sandbox/shuru-client.js'

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/fake-shuru.mjs')
let dir: string
let vms: ShuruVm[] = []

async function start(extra: Partial<Parameters<typeof ShuruVm.start>[0]> = {}): Promise<ShuruVm> {
  const vm = await ShuruVm.start({ bin: FAKE, ...extra })
  vms.push(vm)
  return vm
}

afterEach(async () => {
  await Promise.all(vms.map((vm) => vm.stop()))
  vms = []
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('buildShuruArgs', () => {
  it('maps every option to the flag shuru expects', () => {
    expect(
      buildShuruArgs({
        from: 'kiln-agent',
        allowNet: true,
        allowHostWrites: true,
        allowHosts: ['api.anthropic.com'],
        secrets: { TOK: { from: 'HOST_TOK', hosts: ['api.anthropic.com'] } },
        mounts: { '/h/wt': '/work:rw', '/h/.git': '/gitdir:ro' },
        user: 'agent',
      }),
    ).toEqual([
      'run', '--stdio', '--from', 'kiln-agent', '--allow-net', '--allow-host-writes', '--user', 'agent',
      '--secret', 'TOK=HOST_TOK@api.anthropic.com', '--allow-host', 'api.anthropic.com',
      '--mount', '/h/wt:/work:rw', '--mount', '/h/.git:/gitdir:ro',
    ])
  })

  it('names the DNS server for guest queries, only when there is one', () => {
    expect(buildShuruArgs({ allowNet: true, dnsResolver: '198.19.0.2' })).toEqual(['run', '--stdio', '--allow-net', '--dns-resolver', '198.19.0.2'])
    expect(buildShuruArgs({ allowNet: true })).not.toContain('--dns-resolver')
  })

  it('sets the memory and the cores, only when there are some', () => {
    expect(buildShuruArgs({ memoryMb: 6144, cpus: 4 })).toEqual(['run', '--stdio', '--memory', '6144', '--cpus', '4'])
    expect(buildShuruArgs({})).not.toContain('--memory')
    expect(buildShuruArgs({})).not.toContain('--cpus')
  })

  it('sets the disk size, only when there is one', () => {
    expect(buildShuruArgs({ diskSizeMb: 12288 })).toEqual(['run', '--stdio', '--disk-size', '12288'])
    expect(buildShuruArgs({})).not.toContain('--disk-size')
  })

  it('adds nothing optional by default, so the network stays off', () => {
    expect(buildShuruArgs({})).toEqual(['run', '--stdio'])
  })
})

describe('sandboxFromEnv', () => {
  it('reads what Kiln sets from its config', () => {
    expect(sandboxFromEnv({ YAK_DNS_RESOLVER: '198.19.0.2', YAK_DISK_SIZE_MB: '12288', YAK_MEMORY_MB: '6144', YAK_CPUS: '4' })).toEqual({ dnsResolver: '198.19.0.2', diskSizeMb: 12288, memoryMb: 6144, cpus: 4 })
  })

  it('leaves out what is missing, zero or not a number', () => {
    expect(sandboxFromEnv({})).toEqual({})
    expect(sandboxFromEnv({ YAK_DNS_RESOLVER: '', YAK_DISK_SIZE_MB: '0', YAK_MEMORY_MB: 'lots', YAK_CPUS: '-2' })).toEqual({})
  })
})

describe('ShuruVm against a fake shuru', () => {
  it('runs a process and streams its stdout and exit code', async () => {
    const vm = await start()
    const { code, output } = await vm.run(['echo', 'hello', 'vm'])
    expect(code).toBe(0)
    expect(output).toBe('hello vm\n')
  })

  it('writes stdin to a live process and reads the echo back', async () => {
    const vm = await start()
    const proc = await vm.spawn(['cat'])
    let got = ''
    proc.stdout.on('data', (d: Buffer) => (got += d.toString()))
    await proc.write('one\n')
    await proc.write('two\n')
    await new Promise((r) => setTimeout(r, 50))
    expect(got).toBe('one\ntwo\n')
    await proc.kill()
    expect(await proc.exited).toBe(143)
  })

  it('sends cwd, env and user to the guest process', async () => {
    const vm = await start()
    const { output } = await vm.run(['env'], { cwd: '/work', env: { A: '1' }, user: 'root' })
    expect(JSON.parse(output)).toMatchObject({ cwd: '/work', env: { A: '1' }, user: 'root' })
  })

  it('reports stderr and a non-zero exit', async () => {
    const vm = await start()
    const { code, output } = await vm.run(['nope'])
    expect(code).toBe(127)
    expect(output).toBe('no such command')
  })

  it('passes the built flags to the binary', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'shuru-args-'))
    const log = path.join(dir, 'args.json')
    process.env.FAKE_SHURU_LOG = log
    try {
      await start({ from: 'cp', allowNet: true })
    } finally {
      delete process.env.FAKE_SHURU_LOG
    }
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual(['run', '--stdio', '--from', 'cp', '--allow-net'])
  })

  it('fails with a clear message when the binary is missing', async () => {
    await expect(ShuruVm.start({ bin: '/no/such/shuru' })).rejects.toThrow(/shuru failed to start/)
  })

  it('times out when shuru never says ready', async () => {
    process.env.FAKE_SHURU_NEVER_READY = '1'
    try {
      await expect(ShuruVm.start({ bin: FAKE, readyTimeoutMs: 200 })).rejects.toThrow(/not ready within 200ms/)
    } finally {
      delete process.env.FAKE_SHURU_NEVER_READY
    }
  })

  it('rejects calls after stop', async () => {
    const vm = await start()
    await vm.stop()
    await expect(vm.spawn(['echo'])).rejects.toThrow(/not running/)
  })
})
