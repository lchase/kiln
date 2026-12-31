import { readAutomations } from './automations.js'
import { isShared, readBlueprint } from './blueprint.js'
import { FactoryFiles, UnusablePathError } from './files.js'
import type { Problem } from './problem.js'
import { checkSchema } from './schemas.js'
import { readScorers } from './scorers.js'
import { mergeSkills, readImports, readSkills, withoutTwins, type FindImport } from './skills.js'
import type { Factory, Repository, Skill, Worker } from './types.js'
import { splitFrontmatter, YamlSource, type Path } from './yaml-source.js'

export type ReadResult =
  | { ok: true; factory: Factory; files: Map<string, Buffer> }
  | { ok: false; problems: Problem[] }

const FACTORY = 'factory.yaml'

/** Parts of the spec with their own folder that Kiln can't use yet. */
const LATER_FOLDERS: Record<string, string> = {
  benchmarks: 'benchmarks',
  routers: 'model routers',
  runners: 'runners',
  webhooks: 'webhooks',
}

/** The same, for keys in `factory.yaml` and in a worker's settings. */
const LATER_FACTORY_KEYS = [
  'extends', 'secrets', 'mcpServers', 'hooks', 'networkPolicy', 'cloudProviders', 'integrations',
]
const LATER_WORKER_KEYS = [
  'extends', 'params', 'spawnableBy', 'harness', 'runner', 'secrets', 'mcpServers', 'requiredRepos', 'hooks',
  'networkPolicy',
]

type RawRepository = Pick<Repository, 'owner' | 'name' | 'codeForge'> & { deferred?: boolean; 'x-kiln'?: Omit<Repository, 'owner' | 'name' | 'codeForge'> }
type RawWorkerDefaults = Record<string, unknown> & { model?: string; runner?: string | null }

/** Reads and checks a factory folder. Reports every mistake it can find, not only the first. `find` gives the files that
 * it takes from other repositories. Without it, they must be in the folder, as they are in a saved factory. */
export function readFactory(root: string, find?: FindImport): ReadResult {
  const files = new FactoryFiles(root)
  const problems: Problem[] = []
  try {
    const factory = read(files, problems, find)
    if (factory && problems.length === 0) return { ok: true, factory, files: files.contents() }
  } catch (err) {
    if (!(err instanceof UnusablePathError)) throw err
    problems.push({ file: '.', message: err.message })
  }
  return { ok: false, problems: problems.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0)) }
}

function read(files: FactoryFiles, problems: Problem[], find: FindImport | undefined): Factory | undefined {
  const text = files.read(FACTORY)
  if (text === undefined) {
    problems.push({ file: FACTORY, message: 'is missing. A factory folder needs one' })
    return undefined
  }
  const source = new YamlSource(FACTORY, text)
  problems.push(...source.problems)
  if (source.problems.length > 0) return undefined

  const { schemaVersion } = source.value
  if (schemaVersion !== undefined && schemaVersion !== '0.2.0') {
    problems.push(source.problem(['schemaVersion'], `Kiln reads version "0.2.0", not ${JSON.stringify(schemaVersion)}`))
    return undefined
  }
  const mistakes = checkSchema('factory', source)
  problems.push(...mistakes)

  const notYet: Problem[] = []
  const hasBlueprint = source.value.blueprint !== undefined
  let kilnKeys: Path[] = []
  const repositories = mistakes.length === 0 ? readRepositories(source, problems, notYet, kilnKeys) : undefined
  const own = readSkills(files, 'skills', problems)
  const imported = readImports(files, find, problems, notYet)
  const shared = withoutTwins([...own.skills, ...imported.skills], problems)
  const { workers, complete } = readWorkers(files, repositories, hasBlueprint, shared, problems, notYet)
  if (!repositories) return undefined

  const defaultsKey = source.value.agentDefaults === undefined ? 'workerDefaults' : 'agentDefaults'
  const defaults = (source.value[defaultsKey] ?? {}) as RawWorkerDefaults
  noteLater(source, defaults, [defaultsKey], LATER_WORKER_KEYS, notYet)
  checkRunner(files, source, defaults.runner, [defaultsKey, 'runner'], problems)
  noteLater(source, source.value, [], LATER_FACTORY_KEYS, notYet)
  const scorerDefaults = (source.value.scorerDefaults ?? {}) as Record<string, unknown> & { model?: string }
  noteLater(source, scorerDefaults, ['scorerDefaults'], ['runner', 'secrets', 'mcpServers'], notYet)

  const blueprint = source.value.blueprint as Record<string, unknown> | undefined
  let workflow: Factory['workflow']
  let round: Factory['round']
  let maxRounds: Factory['maxRounds']
  let comments: Factory['comments']
  if (!blueprint) {
    notYet.push({ file: FACTORY, message: "has no blueprint, and Kiln can't run a factory without one yet" })
  } else if (blueprint.extends !== undefined) {
    notYet.push(source.problem(['blueprint', 'extends'], "Kiln can't use shared blueprints yet"))
  } else {
    const result = readBlueprint(source, files, workers, own.complete && imported.complete && complete)
    problems.push(...result.problems)
    notYet.push(...result.notYet)
    ;({ workflow, round, maxRounds, comments } = result)
    kilnKeys = [...kilnKeys, ...result.kilnKeys]
  }
  problems.push(...misplacedKilnKeys(source, kilnKeys))

  const named = repositories.map(({ owner, name, codeForge, 'x-kiln': needs }) => ({ owner, name, codeForge, ...needs }))
  const automations = readAutomations(files, named, workflow, problems, notYet)
  const scorers = readScorers(files, { groups: [workflow, round], workers, model: scorerDefaults.model }, problems, notYet)
  for (const [folder, what] of Object.entries(LATER_FOLDERS)) {
    if (files.readAll(folder).length > 0) notYet.push({ file: `${folder}/`, message: `Kiln can't use ${what} yet` })
  }

  return {
    version: files.version(),
    name: source.value.name as string,
    repositories: named,
    workers: workers.map((worker) => ({ ...worker, model: worker.model ?? defaults.model })),
    workflow,
    round,
    maxRounds,
    comments,
    automations,
    scorers,
    notYet,
  }
}

function readRepositories(source: YamlSource, problems: Problem[], notYet: Problem[], kilnKeys: Path[]): RawRepository[] {
  const forges = (source.value.codeForges ?? []) as string[]
  const repositories = source.value.repositories as RawRepository[]
  const seen = new Set<string>()
  return repositories.map((raw, i) => {
    const repo = { ...raw, codeForge: raw.codeForge ?? (forges.length === 1 ? forges[0] : undefined) }
    const at = ['repositories', i]
    if (forges.length > 1 && !raw.codeForge) {
      problems.push(source.problem(at, `needs "codeForge", because codeForges lists ${forges.length}`))
    }
    const key = JSON.stringify([repo.codeForge, repo.owner, repo.name])
    if (seen.has(key)) problems.push(source.problem(at, `${repo.owner}/${repo.name} is listed twice`))
    seen.add(key)
    if (repo.codeForge && repo.codeForge !== 'github') {
      notYet.push(source.problem(raw.codeForge ? [...at, 'codeForge'] : ['codeForges'], 'Kiln only works with github yet'))
    }
    if (raw['x-kiln'] !== undefined) {
      const path = [...at, 'x-kiln']
      kilnKeys.push(path)
      problems.push(...checkSchema('repository', source, raw['x-kiln'], path))
    }
    if (raw.deferred) notYet.push(source.problem([...at, 'deferred'], "Kiln can't defer checking out a repository yet"))
    return repo
  })
}

function readWorkers(
  files: FactoryFiles,
  repositories: RawRepository[] | undefined,
  hasBlueprint: boolean,
  shared: Skill[],
  problems: Problem[],
  notYet: Problem[],
): { workers: Worker[]; complete: boolean } {
  const entries = files.list('workers')
  const names = entries.map(({ name }) => name)
  let anyShared = false
  /** Whether every worker's own skills could be read. */
  let complete = true

  const workers = entries.flatMap(({ name, isDir }): Worker[] => {
    if (!isDir) {
      problems.push({ file: `workers/${name}`, message: 'must be a folder with a worker.md in it' })
      return []
    }
    if (name.startsWith('@')) {
      files.readAll(`workers/${name}`)
      notYet.push({ file: `workers/${name}/`, message: "Kiln can't use shared workers yet" })
      anyShared = true
      return []
    }
    const file = `workers/${name}/worker.md`
    const text = files.read(file)
    if (text === undefined) {
      problems.push({ file, message: 'is missing' })
      return []
    }
    const own = readSkills(files, `workers/${name}/skills`, problems)
    complete &&= own.complete
    const skills = mergeSkills(own.skills, shared)

    // Known by name even when broken, so the blueprint isn't blamed for it too.
    const broken: Worker = { name, role: 'unknown', prompt: '', skills }
    const parts = splitFrontmatter(text)
    if (!parts) {
      problems.push({ file, line: 1, message: 'must start with a block of settings between two "---" lines' })
      return [broken]
    }
    const source = new YamlSource(file, parts.frontmatter)
    const mistakes = source.problems.length > 0 ? source.problems : checkSchema('worker', source)
    problems.push(...mistakes, ...misplacedKilnKeys(source, []))
    if (mistakes.length > 0) return [broken]

    const raw = source.value as {
      workerRole?: string | null
      model?: string | null
      runner?: string | null
      extends?: unknown
      spawnableBy?: string[]
      requiredRepos?: Repository[]
    }
    noteLater(source, source.value, [], LATER_WORKER_KEYS, notYet)
    if (raw.extends !== undefined) anyShared = true
    else if (parts.body === '') problems.push({ file, message: 'has no prompt below its settings' })
    checkRunner(files, source, raw.runner, ['runner'], problems)
    if (raw.spawnableBy && hasBlueprint) {
      problems.push(source.problem(['spawnableBy'], "can't be used with a blueprint, which already decides this"))
    }
    raw.spawnableBy?.forEach((other, i) => {
      if (!names.includes(other)) problems.push(source.problem(['spawnableBy', i], `there is no worker "${other}"`))
    })
    raw.requiredRepos?.forEach((repo, i) => {
      if (!repositories) return
      const matches = repositories.filter(
        (known) =>
          known.owner === repo.owner &&
          known.name === repo.name &&
          (repo.codeForge === undefined || known.codeForge === repo.codeForge),
      )
      const at = ['requiredRepos', i]
      if (matches.length === 0) problems.push(source.problem(at, `${repo.owner}/${repo.name} isn't in ${FACTORY}`))
      if (matches.length > 1) problems.push(source.problem(at, 'needs "codeForge", because several repositories match'))
    })
    return [{ name, role: raw.workerRole ?? 'custom', model: raw.model ?? undefined, prompt: parts.body, skills }]
  })

  const foremen = workers.filter(({ role }) => role === 'foreman').map(({ name }) => name)
  if (foremen.length > 1) {
    problems.push({ file: 'workers/', message: `only one worker can be the foreman, but these are: ${foremen.join(', ')}` })
  } else if (foremen.length === 0 && !anyShared && !workers.some(({ role }) => role === 'unknown')) {
    problems.push({ file: 'workers/', message: 'one worker must have "workerRole: foreman"' })
  }
  return { workers, complete }
}

function checkRunner(
  files: FactoryFiles,
  source: YamlSource,
  runner: string | null | undefined,
  at: Path,
  problems: Problem[],
): void {
  if (!runner || isShared(runner)) return
  if (files.read(`runners/${runner}.yaml`) === undefined) {
    problems.push(source.problem(at, `there is no runner "${runner}". Add runners/${runner}.yaml`))
  }
}

function noteLater(
  source: YamlSource,
  value: Record<string, unknown>,
  at: Path,
  keys: string[],
  notYet: Problem[],
): void {
  for (const key of keys) {
    // null means "inherit", the same as leaving it out.
    if (value[key] !== undefined && value[key] !== null) {
      notYet.push(source.problem([...at, key], "Kiln can't use this part of the spec yet"))
    }
  }
}

/** An `x-kiln` key where Kiln doesn't look would do nothing, so it is a mistake. */
function misplacedKilnKeys(source: YamlSource, expected: Path[]): Problem[] {
  const known = new Set(expected.map((path) => path.join('\0')))
  const walk = (value: unknown, at: Path): Problem[] => {
    if (typeof value !== 'object' || value === null) return []
    if (Array.isArray(value)) return value.flatMap((item, i) => walk(item, [...at, i]))
    return Object.entries(value).flatMap(([key, child]) => {
      const path = [...at, key]
      if (key !== 'x-kiln') return walk(child, path)
      return known.has(path.join('\0')) ? walk(child, path) : [source.problem(path, 'does nothing here. It belongs at the top of the file, on a stage, on a route in a list, or on a repository')]
    })
  }
  return walk(source.value, [])
}
