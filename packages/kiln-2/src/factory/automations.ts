import type { FactoryFiles } from './files.js'
import type { Problem } from './problem.js'
import { checkSchema } from './schemas.js'
import type { Automation, Factory, Group, Repository, Stage, WorkStage } from './types.js'
import { isTimeZone, Schedule } from '../cron.js'
import { BOT } from '../github.js'
import { splitFrontmatter, YamlSource } from './yaml-source.js'

/** Parts of the spec's automations that Kiln can't use yet. */
const LATER_KEYS = [
  'extends', 'worker', 'agent', 'displayName', 'model', 'harness', 'runner', 'environmentId', 'secrets', 'mcpServers', 'workerHost',
  'computerUseModel', 'idleTimeoutMinutes', 'requiredRepos', 'required_repos',
]

type Filter = string[] | { in: string[] }

interface RawAutomation {
  enabled?: boolean
  stage?: string
  triggers?: { provider: string; event: string; schedule?: { cron: string }; filter?: Record<string, unknown> & { repos?: Filter; labels?: Filter; reviewer_teams?: Filter; authors?: Filter } }[]
  'x-kiln'?: { newTasksPerDay?: number; trustedBots?: string[]; sameRule?: number; timeZone?: string }
}

const EVENTS: readonly string[] = ['issue_labeled', 'pull_request_review_requested', 'pull_request_opened', 'cron_fired'] satisfies Automation['event'][]

/** The filter that says which ones. */
const NAMES = { issue_labeled: 'labels', pull_request_review_requested: 'reviewer_teams', pull_request_opened: 'authors', cron_fired: undefined } as const

const valuesOf = (filter: Filter | undefined) => (Array.isArray(filter) || filter === undefined ? filter : filter.in)
const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Reads `automations/<name>/automation.md`: one for each kind of work that Kiln finds by itself. */
export function readAutomations(files: FactoryFiles, repositories: Pick<Repository, 'owner' | 'name' | 'checks'>[], workflow: Group | undefined, problems: Problem[], notYet: Problem[]): Automation[] {
  const automations: Automation[] = []
  const known = repositories.map(({ owner, name }) => `${owner}/${name}`)
  for (const { name, isDir } of files.list('automations')) {
    if (!isDir) {
      problems.push({ file: `automations/${name}`, message: 'must be a folder with an automation.md in it' })
      continue
    }
    if (name.startsWith('@')) {
      files.readAll(`automations/${name}`)
      notYet.push({ file: `automations/${name}/`, message: "Kiln can't use shared automations yet" })
      continue
    }
    const file = `automations/${name}/automation.md`
    const text = files.read(file)
    if (text === undefined) {
      problems.push({ file, message: 'is missing' })
      continue
    }
    const parts = splitFrontmatter(text)
    if (!parts) {
      problems.push({ file, line: 1, message: 'must start with a block of settings between two "---" lines' })
      continue
    }
    const source = new YamlSource(file, parts.frontmatter)
    const later = LATER_KEYS.filter((key) => source.value[key] !== undefined && source.value[key] !== null)
    notYet.push(...later.map((key) => source.problem([key], "Kiln can't use this part of the spec yet")))
    // One that is taken from elsewhere can leave out what the rest needs.
    if (later.includes('extends')) continue
    const mistakes = source.problems.length > 0 ? source.problems : checkSchema('automation', source, Object.fromEntries(Object.entries(source.value).filter(([key]) => !LATER_KEYS.includes(key))))
    problems.push(...mistakes)
    if (mistakes.length > 0) continue

    const { enabled = true, stage, triggers = [], 'x-kiln': { newTasksPerDay, trustedBots, sameRule, timeZone } = {} } = source.value as RawAutomation
    const [trigger, second] = triggers
    if (second) notYet.push(source.problem(['triggers', 1], "Kiln can't use more than one trigger in an automation yet"))
    if (!trigger) continue
    const at = ['triggers', 0]
    if (trigger.provider !== (trigger.event === 'cron_fired' ? 'schedule' : 'github') || !EVENTS.includes(trigger.event)) {
      notYet.push(source.problem([...at, 'event'], 'Kiln can only use "issue_labeled", "pull_request_review_requested" and "pull_request_opened" from "github", and "cron_fired" from "schedule" yet'))
      continue
    }
    const event = trigger.event as Automation['event']
    const isReview = event === 'pull_request_review_requested'
    const isUpdate = event === 'pull_request_opened'
    const isSchedule = event === 'cron_fired'
    if (isSchedule) problems.push(...scheduleMistakes(source, trigger.schedule?.cron, timeZone, parts.body))
    else if (trigger.schedule) problems.push(source.problem([...at, 'schedule'], 'only works with the provider "schedule" and the event "cron_fired"'))
    if (timeZone !== undefined && !isSchedule) problems.push(source.problem(['x-kiln', 'timeZone'], 'only works for a schedule'))
    const { repos, [NAMES[event] ?? '']: names, ...others } = trigger.filter ?? {}
    for (const [key, value] of Object.entries(others)) {
      if (key === 'skip_bots' && isUpdate) {
        if (value === 'all') problems.push(source.problem([...at, 'filter', key], 'would leave out the bots that "authors" names. Use "none"'))
        continue
      }
      // This is how Kiln treats everything else that it finds.
      if (key === 'skip_bots' && value === 'all') {
        if (trustedBots) problems.push(source.problem([...at, 'filter', key], 'would leave out the bots that "trustedBots" names. Take it out: all others are skipped anyway'))
        continue
      }
      if (key === 'skip_bots' && event === 'issue_labeled') {
        notYet.push(source.problem([...at, 'filter', key], "Kiln can't take in the issues of every bot. Name those that you trust under x-kiln.trustedBots"))
        continue
      }
      notYet.push(source.problem([...at, 'filter', key], "Kiln can't use this filter yet"))
    }
    const wanted = valuesOf(names as Filter | undefined) ?? []
    if (event === 'issue_labeled' && wanted.length === 0) problems.push(source.problem([...at, 'filter'], 'needs "labels", or every issue would become a task'))
    if (isUpdate && wanted.length === 0) problems.push(source.problem([...at, 'filter'], 'needs "authors", the bots that update your dependencies, such as "dependabot[bot]"'))
    if (trustedBots && event !== 'issue_labeled') problems.push(source.problem(['x-kiln', 'trustedBots'], 'only works for issues, so with the event "issue_labeled"'))
    if (sameRule && event !== 'issue_labeled') problems.push(source.problem(['x-kiln', 'sameRule'], 'only works for issues, so with the event "issue_labeled"'))
    // Anyone can take a name without the ending, which GitHub keeps for bots.
    const noBots = (trustedBots ?? []).filter((bot) => !bot.toLowerCase().endsWith(BOT))
    if (noBots.length > 0) problems.push(source.problem(['x-kiln', 'trustedBots'], `${noBots.map((bot) => `"${bot}"`).join(' and ')} must end with "${BOT}", as every bot's name on GitHub does. A tool with an ordinary account needs to be allowed to write to the repository instead`))
    for (const repo of valuesOf(repos) ?? []) {
      if (!known.some((other) => isSame(other, repo))) problems.push(source.problem([...at, 'filter', 'repos'], `${repo} isn't in factory.yaml`))
    }
    const inRepos = valuesOf(repos)
    const automation: Automation = {
      name, enabled, event, stage, labels: event === 'issue_labeled' ? wanted : [], teams: isReview && wanted.length > 0 ? wanted : undefined, authors: isUpdate ? wanted : undefined, trustedBots, newTasksPerDay, sameRule, prompt: parts.body, schedule: isSchedule && trigger.schedule ? { cron: trigger.schedule.cron, timeZone: timeZone ?? 'UTC' } : undefined,
      repositories: inRepos?.length ? known.filter((repo) => inRepos.some((other) => isSame(other, repo))) : undefined,
    }
    if (isUpdate && enabled) {
      const looksIn = automation.repositories ?? known
      const unchecked = known.filter((repo, index) => looksIn.includes(repo) && !repositories[index]!.checks?.length)
      if (unchecked.length > 0) problems.push(source.problem([...at], `${unchecked.join(' and ')} ${unchecked.length === 1 ? 'has' : 'have'} no x-kiln.checks in factory.yaml, so there is nothing to test an update with. Add them, or name the other repositories under filter.repos`))
    }
    const first = isSchedule ? undefined : automations.find((other) => enabled && other.enabled && takesAllOf(other, automation))
    if (first) problems.push(source.problem([...at, 'filter'], event !== 'issue_labeled' ? `would never get a pull request, because "${first.name}" looks for the same and comes first` : `would never get an issue, because "${first.name}" has the same labels and comes first`))
    if (stage !== undefined && workflow) {
      const mistake = whyNotFrom(workflow, stage, isUpdate)
      if (mistake) problems.push(source.problem(['stage'], mistake))
    }
    automations.push(automation)
  }
  return automations
}

function scheduleMistakes(source: YamlSource, cron: string | undefined, timeZone: string | undefined, prompt: string): Problem[] {
  const mistakes: Problem[] = []
  if (cron === undefined) mistakes.push(source.problem(['triggers', 0], 'needs "schedule" with "cron", its times'))
  else {
    try {
      new Schedule(cron, 'UTC')
    } catch (err) {
      mistakes.push(source.problem(['triggers', 0, 'schedule', 'cron'], (err as Error).message))
    }
  }
  if (timeZone !== undefined && timeZone !== 'local' && !isTimeZone(timeZone)) mistakes.push(source.problem(['x-kiln', 'timeZone'], `"${timeZone}" isn't a time zone. Use a name such as "America/Denver", or "local" for that of this computer`))
  if (prompt.trim() === '') mistakes.push(source.problem(['triggers'], 'needs a text below the settings that says what to do, because its agents are told nothing else'))
  return mistakes
}

/** The factory as a task of this kind goes through it. Throws when it has no such automation. */
export function enterBy(factory: Factory, name: string | undefined): Factory {
  if (name === undefined) return factory
  const automation = factory.automations.find((other) => other.name === name)
  if (!automation) throw new Error(`the factory has no automation "${name}" any more`)
  const { event, stage } = automation
  // Without a stage, running the checks is all that Kiln does for one.
  if (event === 'pull_request_opened' && stage === undefined) return { ...factory, workflow: factory.workflow && { ...factory.workflow, stages: [], start: [{ to: 'end', otherwise: false }] } }
  return stage !== undefined && factory.workflow ? { ...factory, workflow: startingAt(factory.workflow, stage) } : factory
}

const startingAt = (workflow: Group, stage: string): Group => ({ ...workflow, start: [{ to: stage, otherwise: false }] })

/** Whether nothing that the later one asks for is left to it. */
function takesAllOf(first: Automation, later: Automation): boolean {
  const has = (names: string[] = [], wanted: string[] = []) => wanted.every((name) => names.some((other) => isSame(other, name)))
  return first.event === later.event && has(first.labels, later.labels) && has(first.teams, later.teams) && has(first.authors, later.authors) && has(first.trustedBots, later.trustedBots) && (first.repositories === undefined || (later.repositories?.every((repo) => first.repositories!.includes(repo)) ?? false))
}

/** Why the blueprint can't start at this stage. */
function whyNotFrom(workflow: Group, name: string, needsVerdict: boolean): string | undefined {
  const { stages } = workflow
  if (!stages.some((stage) => stage.name === name)) return `"${name}" isn't a stage at the top of the blueprint. It has: ${stages.map((stage) => stage.name).join(', ')}`
  const seen = new Set<string>()
  const queue = [name]
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (seen.has(next)) continue
    seen.add(next)
    queue.push(...(stages.find((stage) => stage.name === next)?.to.map(({ to }) => to) ?? []))
  }
  if (!seen.has('end')) return 'no path from here reaches "end"'
  const work = stages.filter((stage) => seen.has(stage.name)).flatMap(workIn)
  if (needsVerdict && !work.some(({ verdict }) => verdict !== undefined)) return `no stage from "${name}" on has x-kiln.verdict, so nothing would come of a dependency update. Leave out "stage" to only run the checks`
  const made = new Set(work.flatMap(({ artifacts }) => artifacts.map((artifact) => artifact.name)))
  for (const { name: other, checks } of work) {
    const lost = checks.find((check) => check.kind === 'every' && !made.has(check.source.output))
    if (lost?.kind === 'every') return `work can't start here, because the stage "${other}" is checked against ${lost.source.text}, and no stage from here on produces that`
  }
  return undefined
}

const workIn = (stage: Stage): WorkStage[] => (stage.kind === 'work' ? [stage] : stage.kind === 'group' ? stage.group.stages.flatMap(workIn) : [])
