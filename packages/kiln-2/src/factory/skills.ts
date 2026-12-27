import { matchesGlob } from 'node:path/posix'
import { UnusablePathError, type FactoryFiles } from './files.js'
import type { Problem } from './problem.js'
import { checkSchema } from './schemas.js'
import type { Skill } from './types.js'
import { splitFrontmatter, YamlSource } from './yaml-source.js'

/** One commit of another repository. */
export interface ImportSource {
  /** `owner/name` on GitHub. */
  repo: string
  commit: string
}

/** Finds the files of an import: a folder that holds them, or why there is none. */
export type FindImport = (source: ImportSource) => { dir: string } | { problem: string }

/** Where a saved factory keeps the files that it took from elsewhere. Hidden, so no factory has a part by this name. */
const IMPORTED = '.imported'

/** What Kiln can take from another repository. The spec has more. */
const LATER_IMPORTS = ['bundles', 'blueprints', 'workers', 'settings', 'runners', 'automations', 'scorers', 'routers']

export interface SkillsResult {
  skills: Skill[]
  /** False when a mistake may hide some, so a skill that isn't found shouldn't be reported too. */
  complete: boolean
}

/** Reads a folder with one folder per skill. */
export function readSkills(files: FactoryFiles, dir: string, problems: Problem[]): SkillsResult {
  const before = problems.length
  const skills = files.list(dir).flatMap(({ name, isDir }): Skill[] => {
    if (!isDir) {
      problems.push({ file: `${dir}/${name}`, message: 'must be a folder with a SKILL.md in it' })
      return []
    }
    return readSkill(files, `${dir}/${name}`, problems)
  })
  return { skills: withoutTwins(skills, problems), complete: problems.length === before }
}

/** Reads the skills that `imports/` takes from other repositories. `find` is missing for a saved factory, which has them all. */
export function readImports(files: FactoryFiles, find: FindImport | undefined, problems: Problem[], notYet: Problem[]): SkillsResult {
  const before = problems.length + notYet.length
  const skills = files.list('imports').flatMap(({ name, isDir }): Skill[] => {
    const file = `imports/${name}`
    if (isDir || !name.endsWith('.yaml')) {
      problems.push({ file, message: 'must be a file that ends in .yaml' })
      return []
    }
    const source = new YamlSource(file, files.read(file) ?? '')
    const mistakes = source.problems.length > 0 ? source.problems : checkSchema('import', source)
    problems.push(...mistakes)
    if (mistakes.length > 0) return []

    for (const key of LATER_IMPORTS) {
      if (source.value[key] !== undefined) notYet.push(source.problem([key], 'Kiln can only take skills from another repository yet'))
    }
    const from = readSource(source, problems, notYet)
    const selector = source.value.skills as { include: string[]; exclude?: string[] } | undefined
    if (!from || !selector) return []

    const place = `${IMPORTED}/${name.slice(0, -'.yaml'.length)}`
    if (find) {
      const found = find(from)
      if ('problem' in found) {
        problems.push(source.problem(['source'], found.problem))
        return []
      }
      files.mount(place, found.dir)
    }
    try {
      return selectSkills(files, `${place}/${(source.value.path as string | undefined) ?? '.'}`, selector, from, source, problems)
    } catch (err) {
      if (!(err instanceof UnusablePathError)) throw err
      problems.push(source.problem([], err.message))
      return []
    }
  })
  return { skills, complete: problems.length + notYet.length === before }
}

/** Skills by name. The ones that come first win: a worker's own skill stands in for the factory's. */
export function mergeSkills(...lists: Skill[][]): Skill[] {
  return [...new Map(lists.flat().reverse().map((skill) => [skill.name, skill])).values()].sort((a, b) => (a.name < b.name ? -1 : 1))
}

/** Reports every name that two skills have. */
export function withoutTwins(skills: Skill[], problems: Problem[]): Skill[] {
  const known = new Map<string, Skill>()
  for (const skill of skills) {
    const other = known.get(skill.name)
    if (other) problems.push({ file: `${skill.dir}/SKILL.md`, message: `has the name "${skill.name}", and so does ${other.dir}/SKILL.md` })
    else known.set(skill.name, skill)
  }
  return [...known.values()]
}

/**
 * Why a skill can't start a stage. Claude Code hands the text after its name to the skill, which is everything Kiln
 * tells the agent. A skill that picks single words out of it would drop the rest.
 */
export function whyNotLead(files: FactoryFiles, skill: Skill): string | undefined {
  const text = files.read(`${skill.dir}/SKILL.md`) ?? ''
  const takesWords = /\$\d|\$ARGUMENTS\[/.test(text) || setting(text, 'arguments') !== undefined
  return takesWords && !/\$ARGUMENTS(?!\[)/.test(text)
    ? `can't start a stage, because "${skill.name}" takes single words ($0, $1) and would lose the rest of the task`
    : undefined
}

function readSkill(files: FactoryFiles, dir: string, problems: Problem[]): Skill[] {
  const file = `${dir}/SKILL.md`
  const text = files.read(file)
  if (text === undefined) {
    problems.push({ file, message: 'is missing' })
    return []
  }
  const name = nameOf(text, dir)
  // Claude Code calls it by this name, and it becomes the name of a folder.
  if (!/^[A-Za-z0-9][\w-]*$/.test(name)) {
    problems.push({ file, message: `has the name "${name}". Use only letters, digits, "-" and "_"` })
    return []
  }
  files.readAll(dir)
  return [{ name, dir }]
}

const nameOf = (text: string, dir: string): string => setting(text, 'name') ?? dir.slice(dir.lastIndexOf('/') + 1)

/** A setting of a SKILL.md. Skills in the wild are often not quite YAML, and Claude Code takes them, so this does too. */
function setting(text: string, key: string): string | undefined {
  const line = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(splitFrontmatter(text)?.frontmatter ?? '')
  return line?.[1]?.replace(/\s+#.*$/, '').trim().replace(/^(["'])(.*)\1$/, '$2')
}

function readSource(source: YamlSource, problems: Problem[], notYet: Problem[]): ImportSource | undefined {
  const raw = source.value.source as string | { owner: string; repo: string; codeForge?: string | null; ref?: string | null }
  let host: string | undefined
  let repo: string
  let ref: string | undefined
  if (typeof raw === 'string') {
    const [, before, name, after] = /^\s*(?:([^\s:@/]+)\s*:\s*)?([^@]+?)\s*(?:@([^@]+))?$/.exec(raw) ?? []
    host = before
    repo = name ?? ''
    ref = after?.trim()
  } else {
    host = raw.codeForge ?? undefined
    repo = `${raw.owner}/${raw.repo}`
    ref = raw.ref?.trim()
  }
  if ((host !== undefined && host !== 'github' && host !== 'github.com') || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    notYet.push(source.problem(['source'], 'Kiln can only take skills from a repository on github.com yet'))
    return undefined
  }
  if (!/^[0-9a-f]{40}$/.test(ref ?? '')) {
    const now = ref === undefined ? 'names no commit' : `names "${ref}", which isn't a full commit`
    problems.push(source.problem(['source'], `${now}. Write ${repo}@ and all 40 characters of one, because a branch or a tag can change`))
    return undefined
  }
  return { repo, commit: ref! }
}

/** The skills that an import names. Only these become part of the factory. */
function selectSkills(
  files: FactoryFiles,
  root: string,
  { include, exclude = [] }: { include: string[]; exclude?: string[] },
  { repo, commit }: ImportSource,
  source: YamlSource,
  problems: Problem[],
): Skill[] {
  const all = findSkills(files, root).map((dir) => ({ dir, path: dir.slice(root.length + 1), name: nameOf(files.peek(`${dir}/SKILL.md`) ?? '', dir) }))
  include.forEach((entry, i) => {
    if (!all.some((skill) => matches(entry, skill))) {
      problems.push(source.problem(['skills', 'include', i], `${repo} has no skill "${entry}" in commit ${commit.slice(0, 7)}`))
    }
  })
  return all
    .filter((skill) => include.some((entry) => matches(entry, skill)) && !exclude.some((entry) => matches(entry, skill)))
    .flatMap(({ dir }) => readSkill(files, dir, problems))
}

/** Every folder with a SKILL.md. Doesn't look for more skills inside one. */
function findSkills(files: FactoryFiles, dir: string): string[] {
  if (files.peek(`${dir}/SKILL.md`) !== undefined) return [dir]
  return files.list(dir, { skipLinks: true }).flatMap(({ name, isDir }) => (isDir ? findSkills(files, `${dir}/${name}`) : []))
}

/** An entry is a skill's name, its path, or a pattern for either. */
function matches(entry: string, { name, path }: { name: string; path: string }): boolean {
  const wanted = entry.trim().replace(/^\.\//, '').replace(/\/$/, '')
  if (/[*?[]/.test(wanted)) return matchesGlob(path, wanted) || matchesGlob(name, wanted)
  return wanted.includes('/') ? path === wanted : name === wanted
}
