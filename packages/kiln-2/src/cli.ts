#!/usr/bin/env node
import { mkdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { readConfig } from './config.js'
import { describeFactory } from './factory/describe.js'
import { formatProblem } from './factory/problem.js'
import { readFactory } from './factory/read.js'
import { createRedactor } from './redact.js'
import { checkSandbox } from './run/sandbox.js'
import { TaskRunner } from './run/runner.js'
import { startServer } from './server.js'
import { DEFAULT_PORT, kilnHome } from './settings.js'
import { Intake } from './sources/intake.js'
import { createSources } from './sources/index.js'
import { TaskStore } from './store.js'

const USAGE = `Usage: kiln2 serve [--port ${DEFAULT_PORT}]
       kiln2 setup
       kiln2 check <factory folder>

setup checks that agents can run in their sandbox on this computer, and says how to fix what is missing.

check reads a factory, lists its workers, stages and paths, and reports mistakes with their file and line.

Data is kept in $KILN2_HOME, or ~/.kiln2.`

function parsePort(value: string): number {
  const port = Number(value)
  if (!/^\d+$/.test(value) || port > 65535) throw new Error(`--port must be a number from 0 to 65535, got "${value}"`)
  return port
}

/** Two Kilns on one home would both run every task. SQLite's lock also goes away when a process is killed. */
function lockHome(home: string): DatabaseSync {
  const lock = new DatabaseSync(path.join(home, 'lock.db'))
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch {
    throw new Error(`Kiln 2.0 is already running with its data in ${home}`)
  }
  return lock
}

async function serve(port: number): Promise<void> {
  const home = kilnHome()
  mkdirSync(home, { recursive: true, mode: 0o700 })

  const lock = lockHome(home)
  const config = readConfig(home)
  const store = new TaskStore(path.join(home, 'kiln.db'), createRedactor())
  const runner = config && new TaskRunner({ ...config, store, home, factoryDir: config.factory })
  const intake = runner && new Intake({ store, runner, sources: createSources(config.sources) })

  const server = await startServer({
    port,
    uiDir: fileURLToPath(new URL('./ui', import.meta.url)),
    api: { store, runner, intake, user: userInfo().username },
  })
  console.log(`Kiln 2.0 is running at ${server.url} (data in ${home})`)
  if (!config) console.log(`No factory is set up yet. Put its folder in ${path.join(home, 'config.json')}: {"factory": "..."}`)
  runner?.start()
  intake?.start()

  const stop = async () => {
    intake?.close()
    runner?.close()
    await server.close()
    store.close()
    lock.close()
    // Runs in progress would keep this process waiting. They go on without it.
    process.exit(0)
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stop())
}

function check(folder: string): void {
  const result = readFactory(folder)
  if (result.ok) console.log(describeFactory(result.factory))
  else throw new Error(result.problems.map(formatProblem).join('\n'))
}

async function setup(): Promise<void> {
  const problems = await checkSandbox(readConfig(kilnHome())?.sandbox)
  if (problems.length === 0) {
    console.log('Agents can run in the sandbox on this computer.')
    return
  }
  throw new Error(problems.map(({ problem, fix }) => (fix ? `${problem}\n\n    ${fix}\n` : `${problem}\n`)).join('\n').trimEnd())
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
  else if (command === 'setup' && folder === undefined) await setup()
  else if (command === 'check' && folder !== undefined && rest.length === 0) check(folder)
  else throw new Error(USAGE)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
