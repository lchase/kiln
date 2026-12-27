import path from 'node:path'
import { quoted } from './visit.js'

/*
 * Makes a command that runs all tests run only some test files. Kiln works it out from the command and the scripts in
 * package.json, and only for runners where naming a file can never add a test that the whole command leaves out: then a
 * test that fails here also fails in the whole run. Anything that it doesn't fully understand stays as it is.
 */

/** Reads a file of the commit. Undefined when it isn't there. */
export type ReadFile = (name: string) => Promise<string | undefined>

export interface Narrowed {
  command: string
  /** The files it runs. Empty when none belongs to it, and then it runs no tests but still does what comes before them. */
  files: string[]
}

interface Runner {
  /** Options without a value, or with one after `=`, that don't change which files are picked. */
  flags: RegExp
  /** Options whose value is the next word. */
  withValue: RegExp
  /** What names a file. Some runners read a pattern. */
  name: (file: string) => string
  /** Goes with every narrowed run. A few files can't reach the coverage that the whole suite has to. */
  always: string[]
  allowsNone: string
}

const inPattern = (file: string) => file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

const RUNNERS: Record<string, Runner> = {
  vitest: {
    flags: /^(--(silent|globals|run|bail|retry|passWithNoTests|allowOnly|no-[\w-]+|project|config|reporter|environment|pool|maxWorkers|minWorkers|testTimeout|hookTimeout)(=.*)?)$/,
    withValue: /^(-c|--(project|config|reporter|environment|pool|maxWorkers|minWorkers|testTimeout|hookTimeout))$/,
    name: (file) => file,
    always: ['--coverage.enabled=false'],
    allowsNone: '--passWithNoTests',
  },
  jest: {
    flags: /^(-i|--(ci|runInBand|silent|verbose|colors|forceExit|detectOpenHandles|passWithNoTests|no-cache|config|maxWorkers|testTimeout|env)(=.*)?)$/,
    withValue: /^(-c|-w|--(config|maxWorkers|testTimeout|env))$/,
    name: inPattern,
    always: ['--coverage=false'],
    allowsNone: '--passWithNoTests',
  },
  playwright: {
    flags: /^(-x|--(quiet|forbid-only|pass-with-no-tests|fully-parallel|config|project|reporter|workers|retries|timeout|browser)(=.*)?)$/,
    withValue: /^(-c|-j|--(config|project|reporter|workers|retries|timeout|browser))$/,
    name: inPattern,
    always: [],
    allowsNone: '--pass-with-no-tests',
  },
}

/** More than this is hardly fewer than all of them, and too long for a command. */
const MAX_FILES = 100

/** `check` for these test files only. Undefined when Kiln can't tell how. `folders` are the ones with a package.json. */
export async function narrow(check: string, files: string[], read: ReadFile, folders: string[]): Promise<Narrowed | undefined> {
  if (files.length === 0 || files.length > MAX_FILES) return undefined
  const steps = stepsOf(check)
  if (!steps) return undefined
  let folder = '.'
  for (const step of steps.slice(0, -1)) {
    if (step[0] === 'cd') {
      if (step.length !== 2 || step[1]!.startsWith('-') || path.posix.isAbsolute(step[1]!)) return undefined
      folder = path.posix.join(folder, step[1]!)
    } else if (step[0] === 'pushd') return undefined
  }
  const found = await runnerIn(steps.at(-1)!, folder, read, folders)
  if (!found) return undefined
  const { runner, folder: from, separator } = found
  const inside = files.filter((file) => from === '.' || file.startsWith(`${from}/`))
  const names = (inside.length > 0 ? inside : files.slice(0, 1)).map((file) => runner.name(path.posix.relative(from, file)))
  if (names.some((name) => name.startsWith('-'))) return undefined
  const added = [...names, ...runner.always, ...(inside.length > 0 ? [] : [runner.allowsNone])]
  return { command: [check.trim(), ...separator, ...added.map(shown)].join(' '), files: inside }
}

/** Quoted only when it has to be, because you read these commands. */
const shown = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : quoted(word))

interface Found {
  runner: Runner
  /** Where it runs. */
  folder: string
  /** What has to come before anything that is added at the end. */
  separator: string[]
}

async function runnerIn(words: string[], folder: string, read: ReadFile, folders: string[]): Promise<Found | undefined> {
  const [tool, ...rest] = withoutSettings(words)
  if (tool === 'npm') return npmScript(rest, folder, read, folders)
  if (tool === 'npx') return direct(/^(-y|--yes|--no|--no-install)$/.test(rest[0] ?? '') ? rest.slice(1) : rest, folder)
  if (tool === 'yarn' || tool === 'pnpm') {
    if (rest[0] === 'exec') return direct(rest.slice(1), folder)
    const [name, ...args] = rest[0] === 'run' ? rest.slice(1) : rest
    if (!name || name.startsWith('-') || args.includes('--')) return undefined
    const found = await script(name, args, folder, read)
    return found && { ...found, separator: [] }
  }
  return direct([tool ?? '', ...rest], folder)
}

/** `npm test -w packages/app -- --project unit` and the like. */
async function npmScript(words: string[], folder: string, read: ReadFile, folders: string[]): Promise<Found | undefined> {
  const end = words.indexOf('--')
  const own = end === -1 ? words : words.slice(0, end)
  const args = end === -1 ? [] : words.slice(end + 1)
  const names: string[] = []
  let workspace: string | undefined
  let from = folder
  for (let i = 0; i < own.length; i += 1) {
    const [option, value] = own[i]!.split(/=(.*)/s) as [string, string?]
    if (/^(-w|--workspace|--prefix|-C)$/.test(option)) {
      const given = value ?? own[(i += 1)]
      if (!given || workspace !== undefined) return undefined
      if (option === '-w' || option === '--workspace') workspace = given
      else from = path.posix.join(from, given)
    } else if (option.startsWith('-')) {
      if (!/^(-s|--silent|--if-present)$/.test(own[i]!)) return undefined
    } else names.push(own[i]!)
  }
  const [verb, ...more] = names
  const name = /^(test|t|tst)$/.test(verb ?? '') ? 'test' : /^(run|run-script)$/.test(verb ?? '') ? more.shift() : undefined
  if (!name || more.length > 0) return undefined
  if (workspace !== undefined) {
    const found = await workspaceFolder(workspace, from, read, folders)
    if (found === undefined) return undefined
    from = found
  }
  const found = await script(name, args, from, read)
  return found && { ...found, separator: end === -1 ? ['--'] : [] }
}

/** npm takes a workspace by its folder or its name. */
async function workspaceFolder(workspace: string, from: string, read: ReadFile, folders: string[]): Promise<string | undefined> {
  const asFolder = path.posix.join(from, workspace).replace(/\/$/, '')
  if (folders.includes(asFolder)) return asFolder
  const named: string[] = []
  for (const folder of folders) if ((await packageIn(folder, read))?.name === workspace) named.push(folder)
  return named.length === 1 ? named[0] : undefined
}

/** What is added to a script goes to the last command in it. */
async function script(name: string, args: string[], folder: string, read: ReadFile): Promise<Omit<Found, 'separator'> | undefined> {
  const text = (await packageIn(folder, read))?.scripts?.[name]
  const steps = typeof text === 'string' ? stepsOf(text) : undefined
  // One that goes to another folder first would need other paths.
  if (!steps || steps.some(([tool]) => tool === 'cd' || tool === 'pushd')) return undefined
  return direct([...withoutSettings(steps.at(-1)!), ...args], folder)
}

async function packageIn(folder: string, read: ReadFile): Promise<{ name?: unknown; scripts?: Record<string, unknown> } | undefined> {
  try {
    const found: unknown = JSON.parse((await read(path.posix.join(folder, 'package.json'))) ?? '')
    return typeof found === 'object' && found !== null ? found : undefined
  } catch {
    return undefined
  }
}

/** A runner that is called by its own name. One that already names files, or has an option that isn't known here, is left alone. */
function direct([tool = '', ...words]: string[], folder: string): Found | undefined {
  const name = tool.replace(/^(\.\/)?node_modules\/\.bin\//, '')
  const runner = Object.hasOwn(RUNNERS, name) ? RUNNERS[name]! : undefined
  if (!runner) return undefined
  const args = [...words]
  if (name === 'playwright' && args.shift() !== 'test') return undefined
  if (name === 'vitest' && args[0] === 'run') args.shift()
  for (let i = 0; i < args.length; i += 1) {
    if (runner.withValue.test(args[i]!)) {
      i += 1
      if (args[i] === undefined) return undefined
    } else if (!runner.flags.test(args[i]!)) return undefined
  }
  return { runner, folder, separator: [] }
}

/** Without `CI=1` and `cross-env CI=1` at the start. */
function withoutSettings(words: string[]): string[] {
  const isSetting = (word: string) => /^\w+=/.test(word)
  const start = words.findIndex((word) => !isSetting(word) && word !== 'cross-env')
  return start === -1 ? [] : words.slice(start)
}

/** The words of each command that `&&` joins. Undefined when there is anything else in it that a shell would act on. */
function stepsOf(command: string): string[][] | undefined {
  const steps: string[][] = [[]]
  let rest = command.trim()
  while (rest) {
    const and = /^&&\s*/.exec(rest)
    const word = and ? undefined : /^(?:[\w@%+=:,./^-]|'[^'\n]*'|"[^"\n$`\\!]*")+(?=\s|$)/.exec(rest)
    if (!and && !word) return undefined
    if (and) steps.push([])
    else steps.at(-1)!.push(word![0].replace(/'([^']*)'|"([^"]*)"/g, (_, single?: string, double?: string) => single ?? double ?? ''))
    rest = rest.slice((and ?? word)![0].length).trimStart()
  }
  return steps.every((words) => words.length > 0) ? steps : undefined
}
