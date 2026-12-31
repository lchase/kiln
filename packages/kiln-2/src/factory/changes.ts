// What differs between two versions of a factory, in words.
import { createHash } from 'node:crypto'
import { isJudged } from '../run/foreman.js'
import type { Factory, Group, Repository, Route, Stage, WorkStage } from './types.js'

/** One saved version. */
export interface SavedFactory {
  factory: Factory
  files: Map<string, Buffer>
}

export interface FactoryChange {
  /** Such as `Review: opus instead of sonnet`. */
  text: string
  /** It is only about which repositories there are and what they need, or about what finished work is judged by, not about how the work is done. */
  isSetup?: true
}

const FACTORY = 'factory.yaml'

/** The same for two versions that differ only in their repositories, in what finished work is judged by, or in nothing that Kiln uses, such as a comment in `factory.yaml`. */
export function workingsOf({ factory, files }: SavedFactory): string {
  const { version: _version, repositories: _repositories, scorers: _scorers, notYet: _notYet, ...workings } = factory
  const hash = createHash('sha256').update(JSON.stringify(workings))
  for (const [file, content] of files) if (file !== FACTORY && !file.startsWith('scorers/')) hash.update(`${file}\0${content.length}\0`).update(content)
  return hash.digest('hex').slice(0, 16)
}

/** What is different in `after`, the most telling first. Empty only when they are the same. */
export function changesBetween(before: SavedFactory, after: SavedFactory): FactoryChange[] {
  const [old, now] = [before.factory, after.factory]
  if (old.version === now.version) return []
  const changedFiles = [...new Set([...before.files.keys(), ...after.files.keys()])].filter((file) => !same(before.files.get(file)?.toString('base64'), after.files.get(file)?.toString('base64')))
  const texts = [...stageChanges(old, now), ...skillChanges(old, now, changedFiles), ...roundChanges(old, now), ...automationChanges(old, now)]
  const setup = [...repositoryChanges(old.repositories, now.repositories), ...scorerChanges(old, now)]
  if (old.name !== now.name) texts.push(`The factory is called ${now.name} instead of ${old.name}`)
  if (texts.length === 0 && setup.length === 0) {
    const others = changedFiles.filter((file) => file !== FACTORY)
    texts.push(others.length > 0 ? `Changed: ${listOf(others)}` : `Nothing that Kiln uses, such as a comment in ${FACTORY}`)
  }
  return [...texts.map((text) => ({ text })), ...setup.map((text) => ({ text, isSetup: true as const }))]
}

function scorerChanges({ scorers: old }: Factory, { scorers: now }: Factory): string[] {
  const named = (all: Factory['scorers'], name: string) => all.find((scorer) => scorer.name === name)
  return [
    ...now.filter(({ name }) => !named(old, name)).map(({ name }) => `New scorer: ${name}`),
    ...old.filter(({ name }) => !named(now, name)).map(({ name }) => `Without the scorer ${name}`),
    ...now.filter((scorer) => named(old, scorer.name) && !same(named(old, scorer.name), scorer)).map(({ name }) => `The scorer ${name} is different`),
  ]
}

interface Place {
  label: string
  stage: Stage
}

/** Every stage by its place, also those inside others and those of a round. */
function placesOf({ workflow, round }: Factory): Map<string, Place> {
  const places = new Map<string, Place>()
  const walk = (group: Group | undefined, at: string) => {
    for (const stage of group?.stages ?? []) {
      places.set(`${at}/${stage.name}`, { label: labelOf(stage), stage })
      if (stage.kind === 'group') walk(stage.group, `${at}/${stage.name}`)
    }
  }
  walk(workflow, '')
  walk(round, 'round')
  return places
}

const labelOf = ({ name, displayName }: Stage) => displayName ?? capitalized(name.replaceAll(/[_-]+/g, ' '))

function stageChanges(old: Factory, now: Factory): string[] {
  const [before, after] = [placesOf(old), placesOf(now)]
  const isInside = (places: Map<string, Place>, at: string) => places.has(at.slice(0, at.lastIndexOf('/')))
  // Stages inside a new one are part of it.
  const only = (some: Map<string, Place>, others: Map<string, Place>) => {
    const missing = new Map([...some].filter(([at]) => !others.has(at)))
    return unique([...missing].filter(([at]) => !isInside(missing, at)).map(([, { label }]) => label))
  }
  const both = [...after].flatMap(([at, { label, stage }]) => {
    const earlier = before.get(at)?.stage
    return earlier ? [{ label, was: earlier, is: stage }] : []
  })
  /** The names of the stages for which it holds, in front of what is said about them. */
  const about = new Map<string, string[]>()
  const say = (label: string, text: string) => about.set(text, unique([...(about.get(text) ?? []), label]))
  for (const { label, was, is } of both) {
    if (was.kind === 'work' && is.kind === 'work') for (const text of workChanges(old, now, was, is)) say(label, text)
    else if (was.kind !== is.kind) say(label, 'made of other stages')
    if (was.kind === 'group' && is.kind === 'group') {
      if (was.group.worker !== is.group.worker) say(label, `led by ${is.group.worker} instead of ${was.group.worker}`)
      if (was.group.parallel !== is.group.parallel) say(label, is.group.parallel ? 'its stages run at the same time' : 'its stages run one after the other')
      if (!sameRoutes(was.group.start, is.group.start)) say(label, 'work starts elsewhere in it')
    }
    for (const text of approvalChanges(was, is)) say(label, text)
    if (!sameRoutes(was.to, is.to)) say(label, 'work goes elsewhere after it')
  }
  const [leadsBefore, leadsNow] = [choosersIn(old), choosersIn(now)]
  return [
    ...only(after, before).map((label) => `New stage: ${label}`),
    ...only(before, after).map((label) => `Without the stage ${label}`),
    ...[...about].map(([text, labels]) => `${listOf(labels)}: ${text}`),
    ...(old.workflow && now.workflow && !sameRoutes(old.workflow.start, now.workflow.start) ? ['Work starts at another stage'] : []),
    ...[...leadsNow].filter((worker) => leadsBefore.has(worker) && modelOf(old, worker) !== modelOf(now, worker)).map((worker) => `Choosing the way (${worker}): ${modelWords(modelOf(old, worker), modelOf(now, worker))}`),
  ]
}

function workChanges(old: Factory, now: Factory, was: WorkStage, is: WorkStage): string[] {
  const [workerBefore, workerNow] = [old, now].map((factory, index) => factory.workers.find(({ name }) => name === [was, is][index]!.worker))
  const [skillsBefore, skillsNow] = [was, is].map((stage) => stage.skills.map(({ name }) => name))
  const added = skillsNow!.filter((name) => !skillsBefore!.includes(name))
  const removed = skillsBefore!.filter((name) => !skillsNow!.includes(name))
  const rest = ({ name: _name, displayName: _displayName, worker: _worker, prompt: _prompt, skills: _skills, lead: _lead, gates: _gates, to: _to, artifacts: _artifacts, outputs: _outputs, checks: _checks, skipsChecks: _skipsChecks, maxQuestions: _maxQuestions, ...others }: WorkStage) => others
  return [
    ...(workerBefore?.model !== workerNow?.model ? [modelWords(workerBefore?.model, workerNow?.model)] : []),
    ...(was.worker !== is.worker ? [`done by ${is.worker} instead of ${was.worker}`] : []),
    ...(was.prompt !== is.prompt || workerBefore?.prompt !== workerNow?.prompt || workerBefore?.role !== workerNow?.role || was.inputs !== is.inputs ? ['other instructions'] : []),
    ...(was.lead?.name !== is.lead?.name ? [is.lead ? `starts with the skill ${is.lead.name}` : `no longer starts with the skill ${was.lead!.name}`] : []),
    ...(added.length > 0 ? [`now with ${skillWord(added)} ${listOf(added)}`] : []),
    ...(removed.length > 0 ? [`without ${skillWord(removed)} ${listOf(removed)}`] : []),
    ...(!same(was.artifacts, is.artifacts) || was.outputs !== is.outputs ? ['hands over something else'] : []),
    ...(!same(was.checks, is.checks) || was.skipsChecks !== is.skipsChecks ? ['Kiln checks something else after it'] : []),
    ...(was.maxQuestions !== is.maxQuestions ? [`may ask ${is.maxQuestions} instead of ${was.maxQuestions} questions`] : []),
    ...(!same(rest(was), rest(is)) ? ['other settings'] : []),
  ]
}

/** The workers that decide where work goes next, because no fixed rule does. */
function choosersIn(factory: Factory): Set<string> {
  const groups = [factory.workflow, factory.round, ...[...placesOf(factory).values()].map(({ stage }) => (stage.kind === 'group' ? stage.group : undefined))]
  const chooses = (group: Group) => [group.start, ...group.stages.map(({ to }) => to)].some((routes) => routes.length > 1 && routes.some(isJudged))
  return new Set(groups.flatMap((group) => (group && chooses(group) ? [group.worker] : [])))
}

const modelOf = (factory: Factory, worker: string) => factory.workers.find(({ name }) => name === worker)?.model
const modelWords = (was: string | undefined, is: string | undefined) => `${is ?? "Claude Code's own choice of model"} instead of ${was ?? "Claude Code's own choice of model"}`
const skillWord = (names: string[]) => (names.length === 1 ? 'the skill' : 'the skills')

function approvalChanges(was: Stage, is: Stage): string[] {
  const names = (stage: Stage) => stage.gates.map(({ name }) => name)
  const added = is.gates.filter(({ name }) => !names(was).includes(name)).length
  const removed = was.gates.filter(({ name }) => !names(is).includes(name)).length
  if (added > removed) return ['asks for your approval']
  if (removed > added) return ["no longer asks for an approval"]
  return same(was.gates, is.gates) ? [] : ['another approval']
}

/** Skills whose own files are different. The ones that a stage got or lost are said with the stage. */
function skillChanges(old: Factory, now: Factory, changedFiles: string[]): string[] {
  const dirsOf = (factory: Factory) => new Map(factory.workers.flatMap(({ skills }) => skills.map(({ dir, name }) => [dir, name] as const)))
  const before = dirsOf(old)
  const used = new Set([...placesOf(now).values()].flatMap(({ stage }) => (stage.kind === 'work' ? [...stage.skills, ...(stage.lead ? [stage.lead] : [])].map(({ dir }) => dir) : [])))
  const names = [...dirsOf(now)].filter(([dir]) => before.has(dir) && used.has(dir) && changedFiles.some((file) => file.startsWith(`${dir}/`))).map(([, name]) => name)
  return names.length > 0 ? [`Changed ${names.length === 1 ? 'skill' : 'skills'}: ${listOf(unique(names))}`] : []
}

function roundChanges(old: Factory, now: Factory): string[] {
  if (!old.round && !now.round) return []
  if (!old.round) return ['Kiln goes on working on an open pull request']
  if (!now.round) return ['Kiln no longer works on an open pull request']
  return [
    ...(old.maxRounds !== now.maxRounds ? [`Up to ${now.maxRounds} instead of ${old.maxRounds} rounds on a pull request`] : []),
    ...(!same(old.comments, now.comments) ? ['It answers comments on a pull request in another way'] : []),
    ...(!sameRoutes(old.round.start, now.round.start) ? ['A round on a pull request starts at another stage'] : []),
  ]
}

function automationChanges(old: Factory, now: Factory): string[] {
  const before = new Map(old.automations.map((automation) => [automation.name, automation]))
  const after = new Set(now.automations.map(({ name }) => name))
  return [
    ...now.automations.flatMap((automation) => {
      const { name, enabled } = automation
      const was = before.get(name)
      if (!was) return [`New automation: ${name}`]
      if (was.enabled !== enabled) return [`Automation ${name}: turned ${enabled ? 'on' : 'off'}`]
      return same(was, automation) ? [] : [`Automation ${name}: ${was.prompt !== automation.prompt ? 'other instructions' : 'other settings'}`]
    }),
    ...old.automations.filter(({ name }) => !after.has(name)).map(({ name }) => `Without the automation ${name}`),
  ]
}

const SETUP: [keyof Repository, string][] = [
  ['checks', 'checks'],
  ['setup', 'setup'],
  ['allow', 'allowed websites'],
  ['checkpoint', 'checkpoint'],
]

function repositoryChanges(old: Repository[], now: Repository[]): string[] {
  const nameOf = ({ owner, name }: Repository) => `${owner}/${name}`
  const before = new Map(old.map((repo) => [nameOf(repo), repo]))
  const after = new Set(now.map(nameOf))
  return [
    ...now.flatMap((repo) => {
      const was = before.get(nameOf(repo))
      if (!was) return [`New repository: ${nameOf(repo)}`]
      const different = SETUP.filter(([key]) => !same(was[key], repo[key])).map(([, word]) => word)
      return different.length > 0 ? [`${nameOf(repo)}: other ${listOf(different)}`] : []
    }),
    ...old.filter((repo) => !after.has(nameOf(repo))).map((repo) => `Without the repository ${nameOf(repo)}`),
  ]
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const sameRoutes = (a: Route[], b: Route[]) => same(a, b)
const unique = <T>(all: T[]) => [...new Set(all)]
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const listOf = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''))
