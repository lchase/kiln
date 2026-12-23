import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { stopProcessesWith } from '../../src/run/process-tree.js'

const dir = mkdtempSync(path.join(tmpdir(), 'kiln-2-ps-'))
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('is fine with a process that ends by itself after it was listed', async () => {
  const { pid } = spawnSync(process.execPath, ['--version'])
  // Lists the ended process twice, as if it ended just before it was signalled, and then no more.
  const ps = `#!/bin/sh\necho call >> "${dir}/calls"\n[ "$(wc -l < "${dir}/calls")" -gt 2 ] || echo "${pid} 1 ${pid} S some-agent"\n`
  writeFileSync(path.join(dir, 'ps'), ps)
  chmodSync(path.join(dir, 'ps'), 0o755)
  vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH}`)

  await expect(stopProcessesWith('some-agent')).resolves.toBeUndefined()
})
