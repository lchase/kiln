import type { Group, Route, Stage, WorkStage } from '../factory/types.js'
import type { Rule, RuleValue } from '../factory/rules.js'
import type { HistoryEntry } from '../store.js'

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

export type NextStep =
  | { type: 'start'; visit: string; stage: WorkStage; sentBack?: SentBack }
  /** Started and not finished: running, or cut off when Kiln stopped. */
  | { type: 'running'; visit: string; stage: WorkStage; sentBack?: SentBack; runId: string }
  /** `opened` is false until the approval is in the history. */
  | { type: 'waiting'; approval: Approval; opened: boolean }
  /** No route may be taken. */
  | { type: 'stuck'; reason: string }
  | { type: 'done' }

/**
 * Works out what comes next by replaying a task's history over its workflow.
 * The same history always gives the same answer, and nothing else is
 * remembered, so a restart needs no recovery of its own.
 */
export function nextStep(workflow: Group, history: HistoryEntry[]): NextStep {
  return walk(workflow, '', 1, history, undefined) ?? { type: 'done' }
}

/** The results a rule can read, by name. */
type Outputs = Record<string, unknown>

/** Follows one visit to a group. Undefined when it has reached the group's end. */
function walk(group: Group, prefix: string, round: number, history: HistoryEntry[], entered: SentBack | undefined): NextStep | undefined {
  // Both start from zero on every visit to the group.
  const visits = new Map<string, number>()
  const taken = new Map<Route, number>()
  const order = stagesInOrder(group).map(({ name }) => name)
  let sentBack = entered

  let next = choose(group.start, { entry: { reason: round === 1 ? 'new' : 'changes_requested' } }, taken, 'start')
  for (;;) {
    if ('stuck' in next) return { type: 'stuck', reason: next.stuck }
    const { to } = next
    if (to === 'end') return undefined
    const stage = group.stages.find(({ name }) => name === to)
    if (!stage) throw new Error(`there is no stage "${to}"`)

    const count = (visits.get(stage.name) ?? 0) + 1
    visits.set(stage.name, count)
    const visit = `${prefix}${stage.name}#${count}`

    const working = visitStage(stage, visit, count, history, sentBack)
    if (working) return working
    sentBack = undefined

    const outputs = outputsOf(visit, history)
    let note: string | undefined
    let sentBackBy: string | undefined
    for (const gate of stage.gates) {
      const approval = { visit: `${visit}/${gate.name}`, about: visit, question: gate.prompt }
      const answered = history.find((entry) => entry.type === 'approval.answered' && entry.visit === approval.visit)
      if (answered?.type !== 'approval.answered') {
        const opened = history.some((entry) => entry.type === 'approval.opened' && entry.visit === approval.visit)
        return { type: 'waiting', approval, opened }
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
    const hasRoute = stage.to.some(({ rule }) => rule?.output === sentBackBy)
    next = sentBackBy && !hasRoute ? { to: stage.name } : choose(stage.to, outputs, taken, stage.name)
    // On round two the stages after this one were visited before too, but for them the work moves on.
    if ('to' in next && visits.has(next.to) && order.indexOf(next.to) <= order.indexOf(stage.name)) sentBack = { from: visit, reason: note ?? next.when ?? '' }
  }
}

/** What is left to do inside this visit, before its approvals. */
function visitStage(stage: Stage, visit: string, count: number, history: HistoryEntry[], sentBack: SentBack | undefined): NextStep | undefined {
  if (stage.kind === 'group') return walk(stage.group, `${visit}/`, count, history, sentBack)
  if (stage.kind !== 'work') throw new Error(`Kiln can't run the stage "${stage.name}" yet`)

  const started = history.find((entry) => entry.type === 'visit.started' && entry.visit === visit)
  if (started?.type !== 'visit.started') return { type: 'start', visit, stage, sentBack }
  if (history.some((entry) => entry.type === 'visit.finished' && entry.visit === visit)) return undefined
  return { type: 'running', visit, stage, sentBack, runId: started.runId }
}

/** What a visit produced. For a group, the newest of what the stages inside produced. */
function outputsOf(visit: string, history: HistoryEntry[]): Outputs {
  const outputs: Outputs = {}
  for (const entry of history) {
    if (entry.type === 'visit.finished' && (entry.visit === visit || entry.visit.startsWith(`${visit}/`))) Object.assign(outputs, entry.output)
  }
  return outputs
}

type Choice = { to: string; when?: string } | { stuck: string }

/** Takes the first route that applies. One that is used up never gives way to the next. */
function choose(routes: Route[], outputs: Outputs, taken: Map<Route, number>, from: string): Choice {
  const isPlain = routes.length === 1 && routes[0]?.when === undefined
  const route = isPlain ? routes[0] : routes.find(({ rule, otherwise }) => (rule ? holds(rule, outputs) : otherwise))
  if (!route) return { stuck: `None of the routes from "${from}" applies` }

  const count = taken.get(route) ?? 0
  if (route.maxVisits !== undefined && count >= route.maxVisits) {
    const times = count === 1 ? 'once' : `${count} times`
    return { stuck: `"${from}" already sent the work to "${route.to}" ${times}, which is the limit, and would again: ${route.when}` }
  }
  taken.set(route, count + 1)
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
export function stagesInOrder({ start, stages }: Group): Stage[] {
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
