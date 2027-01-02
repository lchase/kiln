#!/usr/bin/env node
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { readConfig } from './config.js'
import { describeFactory } from './factory/describe.js'
import { formatProblem } from './factory/problem.js'
import { readFactory } from './factory/read.js'
import { isClear, type AddedPlan } from './plan.js'
import { createRedactor } from './redact.js'
import { Imports } from './run/imports.js'
import { checkpointsFor, checkSandbox } from './run/sandbox.js'
import { Reruns } from './run/reruns.js'
import { TaskRunner } from './run/runner.js'
import { startServer } from './server.js'
import { DEFAULT_PORT, kilnHome } from './settings.js'
import { Intake } from './sources/intake.js'
import { createSources } from './sources/index.js'
import { readFolder } from './sources/read-folder.js'
import { TaskStore, type AddedFile, type FactorySummary } from './store.js'

const USAGE = `Usage: kiln2 serve [--port ${DEFAULT_PORT}]
       kiln2 setup
       kiln2 check <factory folder>
       kiln2 add <file.md or folder> [--repo <owner/name>] [--port ${DEFAULT_PORT}]
       kiln2 add <link of a pull request> [--port ${DEFAULT_PORT}]

setup checks that agents can run in their sandbox on this computer, and says how to fix what is missing.

check reads a factory, lists its workers, stages and paths, and reports mistakes with their file and line.

add makes a task from a markdown file, or a plan from a folder of them, in the Kiln that is running. It needs --repo
when the factory has several. With the link of a pull request on GitHub, Kiln reviews that one, whoever wrote it.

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
  // yak, which runs every sandbox, reads it from here.
  const { dnsResolver, diskSizeMb, memoryMb, cpus } = config?.sandbox ?? {}
  for (const [name, value] of [['YAK_DNS_RESOLVER', dnsResolver], ['YAK_DISK_SIZE_MB', diskSizeMb], ['YAK_MEMORY_MB', memoryMb], ['YAK_CPUS', cpus]] as const) {
    if (value) process.env[name] = String(value)
  }
  const redactor = createRedactor()
  const store = new TaskStore(path.join(home, 'kiln.db'), redactor)
  const runner = config && new TaskRunner({ ...config, store, home, factoryDir: config.factory })
  const reruns = runner && new Reruns({ ...config, store, home, factoryDir: config.factory, runner, redactor })
  const intake = runner && new Intake({ store, runner, ...createSources(config.sources) })

  const server = await startServer({
    port,
    uiDir: fileURLToPath(new URL('./ui', import.meta.url)),
    api: { store, runner, reruns, intake, startFoldersUpTo: config?.sources?.folders?.startPlansUpTo, user: userInfo().username },
  })
  console.log(`Kiln 2.0 is running at ${server.url} (data in ${home})`)
  if (!config) console.log(`No factory is set up yet. Put its folder in ${path.join(home, 'config.json')}: {"factory": "..."}`)
  runner?.start()
  reruns?.start()
  intake?.start()

  const stop = async () => {
    intake?.close()
    runner?.close()
    reruns?.close()
    await server.close()
    store.close()
    reruns?.store.close()
    lock.close()
    // Runs in progress would keep this process waiting. They go on without it.
    process.exit(0)
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stop())
}

async function check(folder: string, home: string): Promise<void> {
  const imports = new Imports(path.join(home, 'imports'))
  let result = readFactory(folder, imports.find)
  if (await imports.settled()) result = readFactory(folder, imports.find)
  if (result.ok) console.log(describeFactory(result.factory))
  else throw new Error(result.problems.map(formatProblem).join('\n'))
}

async function add(file: string, port: number, repo?: string): Promise<void> {
  const isLink = /^https?:\/\//.test(file)
  const isFolder = !isLink && statSync(file).isDirectory()
  const text = isLink || isFolder ? '' : readFileSync(file, 'utf8')
  const base = `http://127.0.0.1:${port}`
  const ask = async <T>(target: string, body?: object): Promise<T> => {
    const init = body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    let answer: T & { error?: string }
    let res: Response
    try {
      res = await fetch(`${base}/api/${target}`, init)
      answer = (await res.json()) as typeof answer
    } catch {
      throw new Error(`Kiln 2.0 doesn't answer on port ${port}. Start it with: kiln2 serve`)
    }
    if (!res.ok) throw new Error(answer.error ?? `Kiln answered with ${res.status}`)
    return answer
  }

  if (isLink) {
    const { task, result } = await ask<AddedFile>('tasks', { link: file })
    console.log(`${result === 'added' ? `Added task ${task.id}` : result === 'asked again' ? `Task ${task.id} reviews this pull request again` : `This pull request is already task ${task.id}, so nothing was added`}: ${task.title}\n${base}/tasks/${task.id}`)
    return
  }
  if (repo === undefined) {
    const { repositories } = await ask<FactorySummary>('factory')
    if (repositories.length !== 1) throw new Error(`Name the repository with --repo. The factory has:\n${repositories.join('\n')}`)
    repo = repositories[0]
  }
  if (isFolder) {
    const { name, files, path: folder } = readFolder(file)
    const { plan, order, result } = await ask<AddedPlan>('plans', { repo, folder: name, files, path: folder })
    const said = {
      added: `Added plan ${plan.id}: ${plan.title}`,
      changed: plan.next ? `Plan ${plan.id} runs, and its files have changed. Kiln asks you before it takes that over: ${plan.title}` : `Plan ${plan.id} now has what the files say: ${plan.title}`,
      'already added': `This folder is already plan ${plan.id}, and nothing in it has changed: ${plan.title}`,
    }
    const left = plan.leftOut.length > 0 ? `\nLeft out, because they aren't tickets: ${plan.leftOut.join(', ')}` : ''
    const points = [...order.unclear.map((ticket) => `- ${ticket.file}: ${ticket.why.join('. ')}.`), ...order.loops.map((loop) => `- ${loop}`)]
    const unclear = isClear(order) ? '' : `\nThe order isn't clear yet:\n${points.join('\n')}`
    const started = plan.approved?.byItself ? (result === 'already added' || plan.next ? 'It started by itself.' : 'It starts now, because every ticket says what it waits for.') : plan.approved ? `${plan.approved.by} approved it already.` : isClear(order) ? `${typeof plan.start === 'object' ? `${plan.start.asks} ` : ''}Nothing starts before you approve the plan.` : 'Nothing has started.'
    console.log(`${said[result]}\nTickets: ${plan.tickets.length}. ${started}${left}${unclear}\n${base}/plans/${plan.id}`)
    return
  }
  const { task, result } = await ask<AddedFile & { result: Exclude<AddedFile['result'], 'asked again'> }>('tasks', { repo, file: { name: path.basename(file), text } })
  const said = {
    added: `Added task ${task.id}: ${task.title}${task.blockedBy.length > 0 ? `\n${task.reason}` : ''}`,
    'checked again': `Task ${task.id} has the changed file, and Kiln checks it again: ${task.title}`,
    'already added': `This file is already task ${task.id}, so nothing was added: ${task.title}`,
  }
  console.log(`${said[result]}\n${base}/tasks/${task.id}`)
}

async function setup(): Promise<void> {
  const config = readConfig(kilnHome())
  // One with mistakes is for `check` to explain.
  const result = config && readFactory(config.factory)
  const repositories = result?.ok ? result.factory.repositories : []
  const problems = await checkSandbox(checkpointsFor(repositories, config?.sandbox))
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
      repo: { type: 'string' },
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
  else if (command === 'check' && folder !== undefined && rest.length === 0) await check(folder, kilnHome())
  else if (command === 'add' && folder !== undefined && rest.length === 0) await add(folder, parsePort(values.port), values.repo)
  else throw new Error(USAGE)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
