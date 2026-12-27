import type { Group, Route, Stage, WorkStage } from '../factory/types.js'
import type { Rule, RuleValue } from '../factory/rules.js'
import type { HistoryEntry } from '../store.js'
import { missingIn } from './facts.js'
import { failureId } from './same-failure.js'

/** A question the task waits on. */
export interface Approval {
  /** Such as `plan#1/plan_ok`. */
  visit: string
  /** The visit whose output is to be judged. */
  about: string
  question: string
}

/** Why work goes back to a stage. */
export interface SentBack {
  /** The visit that sent it. */
  from: string
  /** The route's own words, or yours. */
  reason: string
}

/** What led to a visit, when the work didn't simply move on to it. */
export interface Arrival {
  sentBack?: SentBack
  /** You had this visit done again. `reason` says why it failed, if it did. */
  retryOf?: { visit: string; reason?: string }
  /** The stage gave an answer that isn't true. `tries` counts how often in a row. */
  corrects?: { visit: string; reason: string; output: Record<string, unknown>; tries: number }
  /** The stage stopped to ask you something, and you answered. */
  answered?: boolean
  /** The ticket was changed since this visit checked it. */
  recheckOf?: string
  /** What you want the agent to know. */
  note?: string
}

/** `aside` when it runs next to others, so it must not change the task's files. */
type Work = { visit: string; stage: WorkStage; aside?: true } & Arrival

export type WorkStep =
  | ({ type: 'start' } & Work)
  /** Started and not finished: running, or cut off when Kiln stopped. */
  | ({ type: 'running'; runId: string } & Work)

export type NextStep =
  | WorkStep
  /** Waits until you have it done again. */
  | { type: 'failed'; visit: string; reason: string }
  /** An agent asked you something. */
  | { type: 'asking'; visit: string; question: string }
  /** The ticket lacks something. `opened` is false until this is in the history. */
  | { type: 'unready'; visit: string; missing: string[]; opened: boolean }
  /** `opened` is false until the approval is in the history. */
  | { type: 'waiting'; approval: Approval; opened: boolean }
  /** No route may be taken from this visit. Without `visit`, from a group's start. `atLimit` when you can allow more rounds. */
  | { type: 'stuck'; reason: string; visit?: string; atLimit: boolean }
  | { type: 'done' }

/**
 * Works out what comes next, which is one step except inside a parallel group, by replaying a task's history over its workflow.
 * The same history always gives the same answer, and nothing else is
 * remembered, so a restart needs no recovery of its own.
 */
export function nextSteps(workflow: Group, history: HistoryEntry[]): NextStep[] {
  const steps = walk(workflow, '', 1, history, {})
  return steps.length > 0 ? steps : [{ type: 'done' }]
}

/** The one that matters most. What waits for you can wait until the agents next to it are done. */
export function nextStep(workflow: Group, history: HistoryEntry[]): NextStep {
  const steps = nextSteps(workflow, history)
  return steps.find(isWork) ?? steps.find(({ type }) => type === 'failed') ?? steps[0]!
}

export const isWork = (step: NextStep): step is WorkStep => step.type === 'start' || step.type === 'running'

/** The results a rule can read, by name. */
type Outputs = Record<string, unknown>

/** Follows one visit to a group. Empty when it has reached the group's end. */
function walk(group: Group, prefix: string, round: number, history: HistoryEntry[], entered: Arrival): NextStep[] {
  if (group.parallel) {
    // Each stage goes its own way, as if it were alone in the group.
    return group.stages.flatMap((stage) => {
      const alone: Group = { ...group, parallel: false, start: [{ to: stage.name, otherwise: false }], stages: [{ ...stage, to: [{ to: 'end', otherwise: false }] }] }
      return walk(alone, prefix, round, history, entered).map((step) => (isWork(step) ? { ...step, aside: true as const } : step))
    })
  }
  // Both start from zero on every visit to the group.
  const visits = new Map<string, number>()
  const taken: Taken = new Map()
  const order = stagesInOrder(group).map(({ name }) => name)
  let arrival = entered

  let next = choose(group.start, { entry: { reason: round === 1 ? 'new' : 'changes_requested' } }, taken, 'start', ['entry'])
  let from: string | undefined
  for (;;) {
    if ('stuck' in next) return [{ type: 'stuck', reason: next.stuck, visit: from, atLimit: next.atLimit }]
    const { to } = next
    if (to === 'end') return []
    const stage = group.stages.find(({ name }) => name === to)
    if (!stage) throw new Error(`there is no stage "${to}"`)

    const count = (visits.get(stage.name) ?? 0) + 1
    visits.set(stage.name, count)
    const visit = `${prefix}${stage.name}#${count}`

    const working = visitStage(stage, visit, count, history, arrival)
    if (working.length > 0) return working
    from = visit

    if (history.some((entry) => entry.type === 'question.answered' && entry.visit === visit)) {
      // Whatever led here still holds. This takes no route, so it uses up none.
      arrival = { ...arrival, answered: true }
      next = { to: stage.name }
      continue
    }
    const refused = history.find((entry) => entry.type === 'visit.refused' && entry.visit === visit)
    if (refused?.type === 'visit.refused') {
      const { reason, output } = refused
      arrival = { ...arrival, answered: undefined, corrects: { visit, reason, output, tries: (arrival.corrects?.tries ?? 0) + 1 } }
      next = { to: stage.name }
      continue
    }
    const retried = history.find((entry) => entry.type === 'retried' && entry.visit === visit)
    if (retried?.type === 'retried') {
      const failure = failureOf(visit, history)
      // What it was sent back for still has to be fixed.
      arrival = { sentBack: arrival.sentBack, retryOf: { visit, reason: failure }, note: retried.note }
      next = { to: stage.name }
      continue
    }
    arrival = {}

    const outputs = outputsOf(visit, history)
    const missing = stage.kind === 'work' ? missingIn(stage, outputs) : []
    if (missing.length > 0) {
      const has = (type: HistoryEntry['type']) => history.some((entry) => entry.type === type && 'visit' in entry && entry.visit === visit)
      if (has('ticket.changed')) {
        arrival = { recheckOf: visit }
        next = { to: stage.name }
        continue
      }
      if (!has('ticket.accepted')) return [{ type: 'unready', visit, missing, opened: has('ticket.unready') }]
    }
    let note: string | undefined
    let sentBackBy: string | undefined
    for (const gate of stage.gates) {
      const approval = { visit: `${visit}/${gate.name}`, about: visit, question: gate.prompt }
      const answered = history.find((entry) => entry.type === 'approval.answered' && entry.visit === approval.visit)
      if (answered?.type !== 'approval.answered') {
        const opened = history.some((entry) => entry.type === 'approval.opened' && entry.visit === approval.visit)
        return [{ type: 'waiting', approval, opened }]
      }
      outputs[gate.name] = { answer: answered.answer }
      if (answered.answer === 'revise') {
        note = answered.note
        sentBackBy = gate.name
        // The stage is done again, so there is no use in asking the rest about this version.
        break
      }
    }

    // Without a route for it, the same stage does it again. You decide each time, so that has no limit.
    const added = roundsAdded(visit, history)
    const hasRoute = stage.to.some(({ rule }) => rule?.output === sentBackBy)
    next = sentBackBy && !hasRoute ? { to: stage.name } : choose(stage.to, outputs, taken, stage.name, stage.gates.map(({ name }) => name), added?.rounds)
    if (added?.note) arrival.note = added.note
    // On round two the stages after this one were visited before too, but for them the work moves on.
    if ('to' in next && visits.has(next.to) && order.indexOf(next.to) <= order.indexOf(stage.name)) arrival.sentBack = { from: visit, reason: note ?? next.when ?? '' }
  }
}

/** What is left to do inside this visit, before its approvals. */
function visitStage(stage: Stage, visit: string, count: number, history: HistoryEntry[], arrival: Arrival): NextStep[] {
  if (stage.kind === 'group') return walk(stage.group, `${visit}/`, count, history, arrival)
  if (stage.kind !== 'work') throw new Error(`Kiln can't run the stage "${stage.name}" yet`)

  const at = history.findIndex((entry) => entry.type === 'visit.started' && entry.visit === visit)
  const started = history[at]
  const note = [arrival.note, ...looseNotes(at === -1 ? history : history.slice(0, at))].filter(Boolean).join('\n\n') || undefined
  if (started?.type !== 'visit.started') return [{ type: 'start', visit, stage, ...arrival, note }]
  if (history.some((entry) => (entry.type === 'visit.finished' || entry.type === 'visit.refused' || entry.type === 'retried' || entry.type === 'question.answered') && entry.visit === visit)) return []
  const asked = history.find((entry) => entry.type === 'question.asked' && entry.visit === visit)
  if (asked?.type === 'question.asked') return [{ type: 'asking', visit, question: asked.question }]
  const reason = failureOf(visit, history)
  if (reason !== undefined) return [{ type: 'failed', visit, reason }]
  return [{ type: 'running', visit, stage, ...arrival, note, runId: started.runId }]
}

/** Notes you gave when the task failed between visits. They are for the next one. */
function looseNotes(history: HistoryEntry[]): string[] {
  const since = history.slice(history.findLastIndex((entry) => entry.type === 'visit.started') + 1)
  return since.flatMap((entry) => (entry.type === 'retried' && !entry.visit && entry.note ? [entry.note] : []))
}

function failureOf(visit: string, history: HistoryEntry[]): string | undefined {
  const failed = history.find((entry) => entry.type === 'visit.failed' && entry.visit === visit)
  return failed?.type === 'visit.failed' ? failed.reason : undefined
}

function roundsAdded(visit: string, history: HistoryEntry[]) {
  const added = history.find((entry) => entry.type === 'rounds.added' && entry.visit === visit)
  return added?.type === 'rounds.added' ? added : undefined
}

/** What a visit produced. For a group, the newest of what the stages inside produced. */
function outputsOf(visit: string, history: HistoryEntry[]): Outputs {
  const outputs: Outputs = {}
  for (const entry of history) {
    if (entry.type === 'visit.finished' && (entry.visit === visit || entry.visit.startsWith(`${visit}/`))) Object.assign(outputs, entry.output)
  }
  return outputs
}

type Choice = { to: string; when?: string } | { stuck: string; atLimit: boolean }

interface Use {
  count: number
  /** The rounds you added to its limit. */
  added: number
  /** The rounds you allowed although the failure was the same. */
  free: number
  /** What it was taken for the last time, unless the stage took another route since. */
  failure?: string
}

/** How each route was used. */
type Taken = Map<Route, Use>

/** Takes the first route that applies. One that is used up never gives way to the next. `decided` names what isn't an
 * agent's output, such as your answers. */
function choose(routes: Route[], outputs: Outputs, taken: Taken, from: string, decided: string[], addNow = 0): Choice {
  const isPlain = routes.length === 1 && routes[0]?.when === undefined
  const route = isPlain ? routes[0] : routes.find(({ rule, otherwise }) => (rule ? holds(rule, outputs) : otherwise))
  if (!route) return { stuck: `None of the routes from "${from}" applies`, atLimit: false }

  const { rule, maxVisits } = route
  const { count, added: before, free: freeBefore, failure: last } = taken.get(route) ?? { count: 0, added: 0, free: 0 }
  const added = maxVisits !== undefined && addNow > 0 ? Math.max(before, count + addNow - maxVisits) : before
  const free = freeBefore + addNow
  if (maxVisits !== undefined && count >= maxVisits + added) {
    const times = count === 1 ? 'once' : `${count} times`
    const stuck = `"${from}" already sent the work to "${route.to}" ${times}, which is the limit, and would again: ${route.when}`
    return { stuck, atLimit: true }
  }
  // Only a loop has a limit. Without one, the route leads on.
  const failure = rule && maxVisits !== undefined && !decided.includes(rule.output) ? failureId(outputs[rule.output], rule.field) : undefined
  if (failure !== undefined && failure === last && free === 0) {
    return { stuck: `"${from}" found exactly the same problem again after "${route.to}" worked on it, so another round may not help: ${route.when}`, atLimit: true }
  }
  for (const other of routes) {
    const use = taken.get(other)
    if (use) use.failure = undefined
  }
  taken.set(route, { count: count + 1, added, free: Math.max(0, free - 1), failure })
  return { to: route.to, when: route.when }
}

function holds({ output, field, operator, value }: Rule, outputs: Outputs): boolean {
  let actual: unknown = outputs[output]
  // Nothing there means the stage that makes it didn't run this time.
  for (const name of field) actual = (actual as Record<string, unknown> | undefined)?.[name]
  if (actual === undefined) return false
  switch (operator) {
    case '==':
      return actual === value
    case '!=':
      return actual !== value
    default:
      return compare(operator, actual as RuleValue, value)
  }
}

function compare(operator: '>' | '<' | '>=' | '<=', a: RuleValue, b: RuleValue): boolean {
  if (operator === '>') return a > b
  if (operator === '<') return a < b
  return operator === '>=' ? a >= b : a <= b
}

/** The stages of a group as work moves through them, first to last. Routes that go back don't count. */
export function stagesInOrder({ start, stages, parallel }: Group): Stage[] {
  if (parallel) return stages
  const seen = new Set<string>()
  const ordered: Stage[] = []
  const follow = (routes: Route[]) => {
    // A stage is added in front once everything after it is there.
    for (const { to } of routes.toReversed()) {
      const stage = stages.find(({ name }) => name === to)
      if (!stage || seen.has(to)) continue
      seen.add(to)
      follow(stage.to)
      ordered.unshift(stage)
    }
  }
  follow(start)
  return ordered
}
