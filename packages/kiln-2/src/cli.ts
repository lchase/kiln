#!/usr/bin/env node
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { startServer } from './server.js'
import { DEFAULT_PORT, kilnHome } from './settings.js'

const USAGE = `Usage: kiln2 serve [--port ${DEFAULT_PORT}]

Data is kept in $KILN2_HOME, or ~/.kiln2.`

function parsePort(value: string): number {
  const port = Number(value)
  if (!/^\d+$/.test(value) || port > 65535) throw new Error(`--port must be a number from 0 to 65535, got "${value}"`)
  return port
}

async function serve(port: number): Promise<void> {
  const home = kilnHome()
  mkdirSync(home, { recursive: true, mode: 0o700 })

  const server = await startServer({ port, uiDir: fileURLToPath(new URL('./ui', import.meta.url)) })
  console.log(`Kiln 2.0 is running at ${server.url} (data in ${home})`)

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void server.close())
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: String(DEFAULT_PORT) },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (values.help) {
    console.log(USAGE)
    return
  }
  if (positionals.length !== 1 || positionals[0] !== 'serve') throw new Error(USAGE)
  await serve(parsePort(values.port))
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
