import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { CommandStep } from '../../src/ir/types.js'
import type { CommandLaunch } from '../../src/sandbox/provider.js'

const runCommand = vi.fn<(launch: CommandLaunch) => unknown>()
vi.mock('../../src/sandbox/microvm.js', () => ({ microvmProvider: { id: 'microvm', runCommand: (l: CommandLaunch) => runCommand(l) } }))

function fakeChild(opts: { out?: string; code?: number; error?: Error }) {
  const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => boolean }
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => true
  queueMicrotask(() => {
    if (opts.error) return void child.emit('error', opts.error)
    if (opts.out) child.stdout.write(opts.out)
    child.stdout.end()
    child.stderr.end()
    setTimeout(() => child.emit('close', opts.code ?? 0, null), 5)
  })
  return child
}

const step = (extra: Partial<CommandStep> = {}): CommandStep => ({
  kind: 'command',
  id: 'verify',
  run: 'npm test',
  sandbox: 'microvm',
  ...extra,
})

describe('command steps with sandbox: microvm', () => {
  it('hands the worktree, command, subdirectory, checkpoint and item env to the provider', async () => {
    const { runCommandStep } = await import('../../src/steps/command.js')
    runCommand.mockReturnValue(fakeChild({ out: 'passed\n' }))
    const result = await runCommandStep(step({ cwd: 'pkg', image: 'repo-cp' }), '/wt', { ITEM: '1' })
    expect(runCommand).toHaveBeenCalledWith({ cwd: '/wt', run: 'npm test', subdir: 'pkg', image: 'repo-cp', env: { ITEM: '1' } })
    expect(result).toEqual({ stdout: 'passed\n', stderr: '', exitCode: 0 })
  })

  it('fails with command-failed on a non-zero exit', async () => {
    const { runCommandStep } = await import('../../src/steps/command.js')
    runCommand.mockReturnValue(fakeChild({ code: 1 }))
    await expect(runCommandStep(step(), '/wt')).rejects.toMatchObject({ failure: { reason: 'command-failed' } })
  })

  it('fails with sandbox-error, naming microvm, when the VM cannot start', async () => {
    const { runCommandStep } = await import('../../src/steps/command.js')
    runCommand.mockReturnValue(fakeChild({ error: new Error('no checkpoint') }))
    await expect(runCommandStep(step(), '/wt')).rejects.toMatchObject({
      failure: { reason: 'sandbox-error', detail: expect.stringContaining('microvm failed to start') },
    })
  })
})
