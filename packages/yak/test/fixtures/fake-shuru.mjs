#!/usr/bin/env node
// A stand-in for `shuru run --stdio`. `cat` echoes its input, `echo` prints its args, anything else exits 127.
import { createInterface } from 'node:readline'
const out = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`)
const b64 = (s) => Buffer.from(s).toString('base64')
if (process.env.FAKE_SHURU_LOG) (await import('node:fs')).writeFileSync(process.env.FAKE_SHURU_LOG, JSON.stringify(process.argv.slice(2)))
if (process.env.FAKE_SHURU_NEVER_READY) setInterval(() => {}, 1000)
else out({ method: 'ready' })
let n = 0
const procs = new Map()
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'spawn') {
    const pid = String(++n)
    const [cmd, ...args] = msg.params.argv
    procs.set(pid, cmd)
    out({ id: msg.id, result: { pid } })
    if (cmd === 'echo') {
      out({ method: 'output', params: { pid, stream: 'stdout', data: b64(`${args.join(' ')}\n`) } })
      out({ method: 'exit', params: { pid, code: 0 } })
    } else if (cmd === 'env') {
      out({ method: 'output', params: { pid, stream: 'stdout', data: b64(JSON.stringify(msg.params)) } })
      out({ method: 'exit', params: { pid, code: 0 } })
    } else if (cmd !== 'cat') {
      out({ method: 'output', params: { pid, stream: 'stderr', data: b64('no such command') } })
      out({ method: 'exit', params: { pid, code: 127 } })
    }
  } else if (msg.method === 'input') {
    out({ id: msg.id, result: {} })
    out({ method: 'output', params: { pid: msg.params.pid, stream: 'stdout', data: msg.params.data } })
  } else if (msg.method === 'kill') {
    out({ id: msg.id, result: {} })
    out({ method: 'exit', params: { pid: msg.params.pid, code: 143 } })
  }
})
rl.on('close', () => process.exit(0))
