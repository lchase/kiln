#!/usr/bin/env node
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { describeFactory } from './factory/describe.js'
import { formatProblem } from './factory/problem.js'
import { readFactory } from './factory/read.js'
import { startServer } from './server.js'
import { DEFAULT_PORT, kilnHome } from './settings.js'

const USAGE = `Usage: kiln2 serve [--port ${DEFAULT_PORT}]
       kiln2 check <factory folder>

check reads a factory, lists its workers, stages and paths, and reports mistakes with their file and line.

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

function check(folder: string): void {
  const result = readFactory(folder)
  if (result.ok) console.log(describeFactory(result.factory))
  else throw new Error(result.problems.map(formatProblem).join('\n'))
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
  const [command, folder, ...rest] = positionals
  if (command === 'serve' && folder === undefined) await serve(parsePort(values.port))
  else if (command === 'check' && folder !== undefined && rest.length === 0) check(folder)
  else throw new Error(USAGE)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
