import { enterBy } from './factory/automations.js'
import { ROUND } from './factory/blueprint.js'
import type { Check } from './factory/checks.js'
import { property, resolve } from './factory/rules.js'
import type { Artifact, Factory, Group, Route, Stage, Worker } from './factory/types.js'
import { isJudged } from './run/foreman.js'
import { stagesInOrder } from './run/next.js'

/** What the Workflow page draws. */
export interface WorkflowDetails {
  name: string
  /** Names the exact contents of the factory's files. */
  version: string
  /** Mistakes in the folder now. This is then the last version without any. */
  problems: string[]
  /** One for each place where tasks can begin, and one for a round on a pull request. */
  ways: Way[]
}

/** All that a task can go through from one beginning. */
export interface Way {
  /** `start`, the name of the first stage, or `round`. */
  key: string
  /** The automations whose tasks begin here. */
  automations: string[]
  group: DrawnGroup
}

export interface DrawnGroup {
  /** Who leads it. */
  worker: DrawnWorker
  start: DrawnRoute[]
  /** Only those that work can get to, first to last. */
  stages: DrawnStage[]
  /** They run at the same time. */
  parallel?: true
}

export interface DrawnWorker {
  name: string
  model?: string
}

export interface DrawnStage {
  name: string
  displayName?: string
  approvals: { name: string; question: string }[]
  routes: DrawnRoute[]
  /** The stages inside, when it is a group. Everything below is then missing. */
  group?: DrawnGroup
  worker?: DrawnWorker
  /** What its agents are told. */
  prompt?: string
  /** The skill that starts it. */
  lead?: string
  skills?: string[]
  /** What it must hand over, with the names of the fields. */
  produces?: { name: string; fields: string[] }[]
  /** What Kiln finds out itself, in words. */
  checks?: string[]
}

export interface DrawnRoute {
  /** A stage beside it, or `end`. */
  to: string
  /** `always` when there is no other way. */
  how: 'always' | 'rule' | 'foreman' | 'otherwise'
  when?: string
  /** Such as `review.verdict == 'backend'`. */
  rule?: string
  maxVisits?: number
  /** The task ends there without one. */
  pullRequest?: false
  /** What such a task ended with. */
  outcome?: string
}

/** The factory's workflow, once for each place where tasks can begin. */
export function drawWorkflow(factory: Factory): Pick<WorkflowDetails, 'name' | 'version' | 'ways'> {
  const { name, version, workflow, round, automations, workers } = factory
  const ways = new Map<string, Way>()
  if (workflow) ways.set('start', { key: 'start', automations: [], group: drawGroup(workflow, workers) })
  for (const automation of automations) {
    const group = enterBy(factory, automation.name).workflow
    // Kiln only runs the checks for one like this, so no stage does anything.
    if (!group || group.stages.length === 0) continue
    const key = automation.stage ?? 'start'
    const way = ways.get(key) ?? { key, automations: [], group: drawGroup(group, workers) }
    ways.set(key, { ...way, automations: [...way.automations, automation.name] })
  }
  if (round) ways.set(ROUND, { key: ROUND, automations: [], group: drawGroup(round, workers) })
  return { name, version, ways: [...ways.values()] }
}

function drawGroup(group: Group, workers: Worker[]): DrawnGroup {
  return {
    worker: drawWorker(group.worker, workers),
    start: drawRoutes(group.start),
    stages: stagesInOrder(group).map((stage) => drawStage(stage, workers)),
    parallel: group.parallel || undefined,
  }
}

function drawStage(stage: Stage, workers: Worker[]): DrawnStage {
  const { name, displayName } = stage
  const base = { name, displayName, approvals: stage.gates.map((gate) => ({ name: gate.name, question: gate.prompt })), routes: drawRoutes(stage.to) }
  if (stage.kind === 'shared') return base
  if (stage.kind === 'group') return { ...base, group: drawGroup(stage.group, workers) }
  const { worker, prompt, lead, skills, artifacts, checks, skipsChecks, keepsBehavior } = stage
  return {
    ...base,
    worker: drawWorker(worker, workers),
    prompt,
    lead: lead?.name,
    skills: skills.map((skill) => skill.name),
    produces: artifacts.map((artifact) => ({ name: artifact.name, fields: fieldsOf(artifact) })),
    checks: [
      ...checks.map(inWords),
      ...(keepsBehavior ? ["The repository's checks pass before it too, and it changes no test."] : []),
      ...(skipsChecks ? [] : ["If it changed files, the repository's checks pass."]),
    ],
  }
}

const drawWorker = (name: string, workers: Worker[]): DrawnWorker => ({ name, model: workers.find((worker) => worker.name === name)?.model })

const drawRoutes = (routes: Route[]): DrawnRoute[] =>
  routes.map((route): DrawnRoute => {
    const { to, when, rule, otherwise, maxVisits, pullRequest, outcome } = route
    const how = rule ? 'rule' : otherwise ? 'otherwise' : routes.length > 1 && isJudged(route) ? 'foreman' : 'always'
    return { to, how, when, rule: rule?.text, maxVisits, pullRequest, outcome }
  })

function fieldsOf({ schema }: Artifact): string[] {
  const root = resolve(schema, schema)
  return Object.keys((root.properties as object | undefined) ?? {}).filter((name) => property(root, name))
}

function inWords(check: Check): string {
  const field = check.field.text
  switch (check.kind) {
    case 'every':
      return `${field} has every ${check.source.text}, and nothing else.`
    case 'changed':
      return `It really changed the files in ${field}.`
    case 'exists':
      return `The files in ${field} exist${check.line ? ', and have the line that is named' : ''}.`
    case 'inChange':
      return `The pull request shows the lines in ${field}.`
    case 'earlier':
      return `${field} has each of your earlier comments.`
    case 'quoted':
      return `The words in ${field} are in the ticket.`
    case 'installed':
      return `The lock files have the packages in ${field}, in the versions that are named.`
    case 'handedOver':
      return `It handed over the files in ${field}.`
  }
}
