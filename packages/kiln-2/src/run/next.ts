import type { Group, Route, Stage, WorkStage } from '../factory/types.js'
import type { Rule, RuleValue } from '../factory/rules.js'
import { ROUND } from '../factory/blueprint.js'
import { checkLabel, checksOf, FOREMAN, isDecision, NEW_TESTS, NEXT_STAGE, NONE, openRound, type HistoryEntry, type NewTests } from '../task.js'
import type { Suggestions } from '../suggested.js'
import { missingIn } from './facts.js'
import { failureId } from './same-failure.js'
import { choiceStage, isJudged, optionsIn } from './foreman.js'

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
  /** The visit that sent it, or Kiln's own checks. */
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
  /** The stage was cut off by a limit of the Claude plan. */
  wasPaused?: boolean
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

/** Kiln runs the repository's checks on what this visit left. Without `runId`, they haven't started. */
export type CheckStep = { type: 'check'; visit: string; runId?: string }

export type SyncStep = { type: 'sync'; visit: string }

export type NextStep =
  | WorkStep
  | CheckStep
  /** You approved, so Kiln looks whether the main branch moved while the task waited. `visit` is the approval, or a round
   * that brings the pull request up to date. */
  | SyncStep
  /** Waits until you have it done again. `ofChecks` when only the checks are to be done again. */
  | { type: 'failed'; visit: string; reason: string; ofChecks?: true }
  /** An agent asked you something. */
  | { type: 'asking'; visit: string; question: string }
  /** The ticket lacks something. `opened` is false until this is in the history. */
  | { type: 'unready'; visit: string; missing: string[]; opened: boolean }
  /** `opened` is false until the approval is in the history. */
  | { type: 'waiting'; approval: Approval; opened: boolean; /** Kiln doesn't look at the main branch once you approve. */ skipsMain?: true }
  /** No route may be taken from this visit. Without `visit`, from a group's start. `atLimit` when you can allow more rounds. */
  | { type: 'stuck'; reason: string; visit?: string; atLimit: boolean }
  /** With `pullRequest: false`, nothing is to be pushed. */
  | { type: 'done'; pullRequest?: false; /** What it ended with instead. */ outcome?: string }

/**
 * Works out what comes next, which is one step except inside a parallel group, by replaying a task's history over its workflow.
 * The same history always gives the same answer, and nothing else is
 * remembered, so a restart needs no recovery of its own. `hasChecks` when the repository names commands that check it.
 * `round` is what a round on the open pull request goes through instead.
 */
export function nextSteps(workflow: Group, history: HistoryEntry[], hasChecks = false, round?: Group): NextStep[] {
  const asked = history.findLastIndex(({ type }) => type === 'review.asked')
  const mode: Mode = { hasChecks, aside: false, readsOnly: workflow.readsOnly, before: asked === -1 ? undefined : history.slice(0, asked) }
  const open = openRound(history)
  if (open && !round) throw new Error('the factory has no stages for a round on the pull request')
  const again = open ? history.flatMap((entry) => (entry.type === 'round.answered' && entry.round === open.round && entry.answer === 'revise' ? [entry.note ?? ''] : [])) : []
  let entered: Arrival = {}
  if (open?.update) {
    const news = lookAtMain(`${ROUND}#${open.round}`, history, hasChecks)
    if (news && 'step' in news) return [news.step]
    // It went in without a conflict, so no agent is needed.
    if (!news) return [{ type: 'done' }]
    entered = { sentBack: { from: MAIN, reason: news.problem } }
  }
  const steps = open && round ? walk(round, `${ROUND}#${open.round}/`, 1, history, entered, mode, 'checks_failed', again) : walk(workflow, '', 1, history, {}, mode)
  return steps.length > 0 ? steps : [{ type: 'done' }]
}

/** The one that matters most. What waits for you can wait until the agents next to it are done. */
export function nextStep(workflow: Group, history: HistoryEntry[], hasChecks = false, round?: Group): NextStep {
  const steps = nextSteps(workflow, history, hasChecks, round)
  return steps.find(isWork) ?? steps.find(({ type }) => type === 'failed') ?? steps[0]!
}

/** Who sends work back when the repository's own commands fail. */
const CHECKS = "Kiln's own run of the checks"
/** Who sends a round back. */
const YOU = 'the person this work is for'
/** Who sends it back when it no longer fits the main branch. */
const MAIN = 'Kiln, which merged the main branch into it,'
/** How often in a row the same stage may be sent back for them. */
const MAX_CHECK_ROUNDS = 3

export const isWork = (step: NextStep): step is WorkStep => step.type === 'start' || step.type === 'running'

/** The results a rule can read, by name. */
type Outputs = Record<string, unknown>

/** What holds everywhere inside a group. `aside` when its stages run next to others, so the task's files must stay as they are. */
interface Mode {
  hasChecks: boolean
  aside: boolean
  /** Nothing is ever pushed. */
  readsOnly?: boolean
  /** What belongs to earlier reviews of the same pull request. This one starts afresh, and only counts its visits on. */
  before?: HistoryEntry[]
}

/** Follows one visit to a group. Empty when it has reached the group's end. `why` is the reason for a round, for its rules.
 * `again` has your notes for each time that you sent the whole of it back. */
function walk(group: Group, prefix: string, round: number, history: HistoryEntry[], entered: Arrival, mode: Mode, why?: 'checks_failed', again: string[] = []): NextStep[] {
  const { hasChecks, aside } = mode
  if (group.parallel) {
    // Each stage goes its own way, as if it were alone in the group.
    return group.stages.flatMap((stage) => {
      const alone: Group = { ...group, parallel: false, start: [{ to: stage.name, otherwise: false }], stages: [{ ...stage, to: [{ to: 'end', otherwise: false }] }] }
      return walk(alone, prefix, round, history, entered, { ...mode, hasChecks: false, aside: true }).map((step) => (isWork(step) ? { ...step, aside: true as const } : step))
    })
  }
  // Both start from zero on every visit to the group.
  const visits = new Map<string, number>()
  const taken: Taken = new Map()
  /** How often in a row each stage left work that fails the checks. */
  const failing = new Map<string, Failing>()
  const order = stagesInOrder(group).map(({ name }) => name)
  let arrival = entered

  let decisions = lastVisit(`${prefix}${FOREMAN}`, mode.before)
  /** Takes the next route. When only judgment can tell which one, the lead of the group is asked first. */
  const goOn = (routes: Route[], outputs: Outputs, from: string, decided: string[], addNow?: number): Choice | { steps: NextStep[] } => {
    const isOpen = routes.length > 1 && routes.some(isJudged) && !routes.some(({ rule }) => rule && holds(rule, outputs))
    if (!isOpen) return choose(routes, outputs, taken, from, decided, addNow)
    const asked = choiceStage(group.worker, from, routes, (route) => taken.get(route)?.count ?? 0)
    let why: Arrival = {}
    for (;;) {
      const visit = `${prefix}${FOREMAN}#${++decisions}`
      const working = visitStage(asked, visit, decisions, history, why, { ...mode, aside: true })
      if (working.length > 0) return { steps: working.map((step) => (isWork(step) ? { ...step, aside: true as const } : step)) }
      const retried = history.find((entry) => entry.type === 'retried' && entry.visit === visit)
      if (retried?.type === 'retried') {
        why = { retryOf: { visit, reason: failureOf(visit, history) }, note: retried.note }
        continue
      }
      if (history.some((entry) => entry.type === 'visit.paused' && entry.visit === visit)) {
        why = { ...why, wasPaused: true }
        continue
      }
      const { to, reason } = outputsOf(visit, history)[NEXT_STAGE] as { to: string; reason: string }
      const picked = to === NONE ? routes.find(({ otherwise }) => otherwise) : optionsIn(routes).find(({ id }) => id === to)?.route
      if (!picked) return { stuck: `The ${FOREMAN} couldn't tell where the work goes after "${from}": ${reason}`, atLimit: false, visit }
      return choose(routes, outputs, taken, from, decided, addNow, { route: picked, reason })
    }
  }
  const begin = () => goOn(group.start, { entry: { reason: why ?? (entered.sentBack?.from === MAIN ? 'main_moved' : round === 1 ? 'new' : 'changes_requested') } }, 'start', ['entry'])
  let next = begin()
  let from: string | undefined
  let timesAgain = 0
  for (;;) {
    if ('steps' in next) return next.steps
    if ('stuck' in next) return [{ type: 'stuck', reason: next.stuck, visit: next.visit ?? from, atLimit: next.atLimit }]
    const { to } = next
    if (to === 'end' && timesAgain < again.length) {
      // You decide each time, so every limit inside starts from zero.
      taken.clear()
      failing.clear()
      arrival = { sentBack: { from: YOU, reason: again[timesAgain++]! } }
      next = begin()
      continue
    }
    if (to === 'end') return next.pullRequest === false ? [{ type: 'done', pullRequest: false, outcome: next.outcome }] : []
    const stage = group.stages.find(({ name }) => name === to)
    if (!stage) throw new Error(`there is no stage "${to}"`)

    const count = (visits.get(stage.name) ?? lastVisit(`${prefix}${stage.name}`, mode.before)) + 1
    visits.set(stage.name, count)
    const visit = `${prefix}${stage.name}#${count}`

    const working = visitStage(stage, visit, count, history, arrival, mode)
    if (working.length > 0) return working
    from = visit

    if (history.some((entry) => entry.type === 'question.answered' && entry.visit === visit)) {
      // Whatever led here still holds. This takes no route, so it uses up none.
      arrival = { ...arrival, answered: true }
      next = { to: stage.name }
      continue
    }
    if (history.some((entry) => entry.type === 'visit.paused' && entry.visit === visit)) {
      arrival = { ...arrival, wasPaused: true }
      next = { to: stage.name }
      continue
    }
    const refused = history.find((entry) => entry.type === 'visit.refused' && entry.visit === visit)
    if (refused?.type === 'visit.refused') {
      const { reason, output } = refused
      arrival = { ...arrival, answered: undefined, wasPaused: undefined, corrects: { visit, reason, output, tries: (arrival.corrects?.tries ?? 0) + 1 } }
      next = { to: stage.name }
      continue
    }
    const retried = history.find((entry) => entry.type === 'retried' && entry.visit === visit)
    if (retried?.type === 'retried') {
      const failure = failureOf(visit, history) ?? checkFailure(visit, history)
      // What it was sent back for still has to be fixed.
      arrival = { sentBack: arrival.sentBack, retryOf: { visit, reason: failure }, note: retried.note }
      next = { to: stage.name }
      continue
    }
    const isFix = arrival.sentBack?.from === CHECKS || arrival.sentBack?.from === MAIN
    arrival = {}

    if (hasChecks && stage.kind === 'work' && !stage.skipsChecks && (isFix || hasCommit(visit, history))) {
      const step = checkStep(visit, history)
      if (step) return [step]
      const failure = checkFailure(visit, history)
      if (failure === undefined) failing.delete(stage.name)
      else {
        const { rounds: before, allowed, free, last } = failing.get(stage.name) ?? { rounds: 0, allowed: MAX_CHECK_ROUNDS, free: 0 }
        const added = roundsAdded(visit, history)
        const id = failureId({ failure }, ['exitCode'])
        if (!added && before >= allowed) {
          return [{ type: 'stuck', visit, atLimit: true, reason: `The checks still fail after "${stage.name}" was sent back ${before} times, which is the limit. ${failure}` }]
        }
        if (!added && free === 0 && id !== undefined && id === last) {
          return [{ type: 'stuck', visit, atLimit: true, reason: `The checks fail in exactly the same way after "${stage.name}" worked on it, so another round may not help. ${failure}` }]
        }
        failing.set(stage.name, {
          rounds: before + 1,
          allowed: added ? Math.max(allowed, before + added.rounds) : allowed,
          free: added ? added.rounds - 1 : Math.max(0, free - 1),
          last: id,
        })
        arrival = { sentBack: { from: CHECKS, reason: failure }, note: added?.note }
        next = { to: stage.name }
        continue
      }
    }

    const outputs: Outputs = { [NEW_TESTS]: { result: newTestsAt(visit, history) }, ...outputsOf(visit, history) }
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
    // What is never pushed doesn't have to fit the main branch.
    const skipsMain = aside || mode.readsOnly || stage.to.every(({ pullRequest }) => pullRequest === false)
    // An empty list needs no answer.
    const gates = stage.kind === 'work' && stage.suggests !== undefined && (outputs[stage.suggests] as Suggestions | undefined)?.any === false ? [] : stage.gates
    for (const gate of gates) {
      const approval = { visit: `${visit}/${gate.name}`, about: visit, question: gate.prompt }
      const answered = history.find((entry) => entry.type === 'approval.answered' && entry.visit === approval.visit)
      if (answered?.type !== 'approval.answered') {
        const opened = history.some((entry) => entry.type === 'approval.opened' && entry.visit === approval.visit)
        return [{ type: 'waiting', approval, opened, skipsMain: skipsMain || undefined }]
      }
      outputs[gate.name] = { answer: answered.answer }
      if (answered.answer === 'revise') {
        note = answered.note
        sentBackBy = gate.name
        // The stage is done again, so there is no use in asking the rest about this version.
        break
      }
    }

    let sentBackFrom = visit
    const lastGate = gates.at(-1)
    if (lastGate && sentBackBy === undefined && !skipsMain) {
      const news = lookAtMain(`${visit}/${lastGate.name}`, history, hasChecks)
      if (news && 'step' in news) return [news.step]
      if (news) {
        // You approved another version than there is now, so this goes the way of Send back.
        outputs[lastGate.name] = { answer: 'revise' }
        note = news.problem
        sentBackBy = lastGate.name
        sentBackFrom = MAIN
      }
    }

    // Without a route for it, the same stage does it again. You decide each time, so that has no limit.
    const added = roundsAdded(visit, history)
    const hasRoute = stage.to.some(({ rule }) => rule?.output === sentBackBy)
    next = sentBackBy && !hasRoute ? { to: stage.name } : goOn(stage.to, outputs, stage.name, stage.gates.map(({ name }) => name), added?.rounds)
    if (added?.note) arrival.note = added.note
    // On round two the stages after this one were visited before too, but for them the work moves on.
    if ('to' in next && visits.has(next.to) && order.indexOf(next.to) <= order.indexOf(stage.name)) arrival.sentBack = { from: sentBackFrom, reason: note ?? next.why ?? next.when ?? '' }
  }
}

/** What is left to do inside this visit, before its approvals. */
function visitStage(stage: Stage, visit: string, count: number, history: HistoryEntry[], arrival: Arrival, mode: Mode): NextStep[] {
  if (stage.kind === 'group') return walk(stage.group, `${visit}/`, count, history, arrival, mode)
  if (stage.kind !== 'work') throw new Error(`Kiln can't run the stage "${stage.name}" yet`)

  const at = history.findIndex((entry) => entry.type === 'visit.started' && entry.visit === visit)
  const started = history[at]
  const note = [arrival.note, ...looseNotes(at === -1 ? history : history.slice(0, at))].filter(Boolean).join('\n\n') || undefined
  if (started?.type !== 'visit.started') return [{ type: 'start', visit, stage, ...arrival, note }]
  if (history.some((entry) => (entry.type === 'visit.finished' || entry.type === 'visit.refused' || entry.type === 'visit.paused' || entry.type === 'retried' || entry.type === 'question.answered') && entry.visit === visit)) return []
  const asked = history.find((entry) => entry.type === 'question.asked' && entry.visit === visit)
  if (asked?.type === 'question.asked') return [{ type: 'asking', visit, question: asked.question }]
  const reason = failureOf(visit, history)
  if (reason !== undefined) return [{ type: 'failed', visit, reason }]
  return [{ type: 'running', visit, stage, ...arrival, note, runId: started.runId }]
}

/** What the main branch means for work that you approved: something to do first, a problem, or nothing. */
function lookAtMain(approval: string, history: HistoryEntry[], hasChecks: boolean): { step: NextStep } | { problem: string } | undefined {
  const at = history.findIndex((entry) => (entry.type === 'main.unchanged' || entry.type === 'main.merged') && entry.visit === approval)
  const found = history[at]
  if (found === undefined) {
    // Before Kiln did this, the task simply went on.
    const answered = history.findIndex((entry) => entry.type === 'approval.answered' && entry.visit === approval)
    const hasGoneOn = history.slice(answered).some((entry) => entry.type === 'visit.started' || entry.type === 'approval.opened' || entry.type === 'pull_request.opened')
    return hasGoneOn ? undefined : { step: { type: 'sync', visit: approval } }
  }
  if (found.type !== 'main.merged') return undefined
  const { branch, conflicts } = found
  if (conflicts) {
    return {
      problem:
        `\`${branch}\` changed while this waited. Kiln merged it, and these files conflict:\n\n${conflicts.map((name) => `- ${name}`).join('\n')}\n\n` +
        `They have git's conflict markers now. Edit each one so that both changes work together, and leave no marker. One without markers was deleted on one side, or isn't text: decide which version is right.`,
    }
  }
  const hasWork = history.slice(0, at).some((entry) => entry.type === 'visit.finished' && entry.commit !== undefined)
  if (!hasChecks || !hasWork) return undefined
  const step = checkStep(approval, history)
  if (step) return { step }
  const failure = checkFailure(approval, history)
  return failure === undefined ? undefined : { problem: `\`${branch}\` changed while this waited. Kiln merged it, and now the checks fail. ${failure}` }
}

interface Failing {
  rounds: number
  allowed: number
  /** The rounds you allowed although the failure may stay the same. */
  free: number
  last?: string
}

/** What is left to do for the checks on this visit. Undefined once they have a result. */
function checkStep(visit: string, history: HistoryEntry[]): NextStep | undefined {
  const last = history.findLast((entry) => (entry.type === 'checks.started' || entry.type === 'checks.finished' || entry.type === 'checks.failed') && entry.visit === visit)
  if (last?.type === 'checks.finished') return undefined
  if (last?.type === 'checks.started') return { type: 'check', visit, runId: last.runId }
  if (last?.type !== 'checks.failed') return { type: 'check', visit }
  const isRetried = history.slice(history.indexOf(last)).some((entry) => entry.type === 'retried')
  return isRetried ? { type: 'check', visit } : { type: 'failed', visit, reason: last.reason, ofChecks: true }
}

/** What the agent has to know about the checks that failed. Undefined when none did. */
function checkFailure(visit: string, history: HistoryEntry[]): string | undefined {
  const finished = history.findLast((entry) => entry.type === 'checks.finished' && entry.visit === visit)
  const failed = finished?.type === 'checks.finished' ? finished.results.filter(({ exitCode }) => exitCode !== 0) : []
  if (failed.length === 0) return undefined
  return failed.map((result) => `\`${result.command}\` ${checkLabel(result)}:\n\n${result.output}`).join('\n\n')
}

const hasCommit = (visit: string, history: HistoryEntry[]) =>
  history.some((entry) => entry.type === 'visit.finished' && entry.visit === visit && entry.commit !== undefined)

/** Notes you gave when the task failed between visits. They are for the next one. */
function looseNotes(history: HistoryEntry[]): string[] {
  const since = history.slice(history.findLastIndex((entry) => entry.type === 'visit.started') + 1)
  return since.flatMap((entry) => ((entry.type === 'retried' || entry.type === 'rounds.added') && !entry.visit && entry.note ? [entry.note] : []))
}

function failureOf(visit: string, history: HistoryEntry[]): string | undefined {
  const failed = history.find((entry) => entry.type === 'visit.failed' && entry.visit === visit)
  return failed?.type === 'visit.failed' ? failed.reason : undefined
}

function roundsAdded(visit: string, history: HistoryEntry[]) {
  const added = history.find((entry) => entry.type === 'rounds.added' && entry.visit === visit)
  return added?.type === 'rounds.added' ? added : undefined
}

/** What Kiln knew about the new tests when this visit ended. */
function newTestsAt(visit: string, history: HistoryEntry[]): NewTests['result'] {
  const end = history.findLastIndex((entry) => 'visit' in entry && (entry.visit === visit || entry.visit?.startsWith(`${visit}/`)))
  return checksOf(history.slice(0, end + 1))?.newTests?.result ?? 'unknown'
}

/** What a visit produced. For a group, the newest of what the stages inside produced. */
function outputsOf(visit: string, history: HistoryEntry[]): Outputs {
  const outputs: Outputs = {}
  for (const entry of history) {
    if (entry.type === 'visit.finished' && (entry.visit === visit || (entry.visit.startsWith(`${visit}/`) && !isDecision(entry.visit)))) Object.assign(outputs, entry.output)
  }
  return outputs
}

type Choice =
  | { to: string; when?: string; /** The foreman's own words, when it chose this. */ why?: string; pullRequest?: false; outcome?: string }
  | { stuck: string; atLimit: boolean; /** The visit to do again, when it isn't the last stage's. */ visit?: string }

interface Use {
  count: number
  /** The rounds you added to its limit. */
  added: number
  /** The rounds you allowed although the failure was the same. */
  free: number
  /** What it was taken for the last time, unless the stage took another route since. */
  failure?: string
}

/** The number of the last visit to this place. 0 without any. */
const lastVisit = (place: string, history: HistoryEntry[] = []) =>
  Math.max(0, ...history.flatMap((entry) => ('visit' in entry && entry.visit?.startsWith(`${place}#`) ? [Number.parseInt(entry.visit.slice(place.length + 1), 10)] : [])))

/** How each route was used. */
type Taken = Map<Route, Use>

/** Takes the first route that applies. One that is used up never gives way to the next. `decided` names what isn't an
 * agent's output, such as your answers. `picked` is what the foreman chose, which has the same limits. */
function choose(routes: Route[], outputs: Outputs, taken: Taken, from: string, decided: string[], addNow = 0, picked?: { route: Route; reason: string }): Choice {
  // With only one way on, there is nothing to judge.
  const isPlain = routes.length === 1 && !routes[0]!.rule
  const route = picked ? picked.route : isPlain ? routes[0] : routes.find(({ rule, otherwise }) => (rule ? holds(rule, outputs) : otherwise))
  if (!route) return { stuck: `None of the routes from "${from}" applies`, atLimit: false }

  const { rule, maxVisits } = route
  const { count, added: before, free: freeBefore, failure: last } = taken.get(route) ?? { count: 0, added: 0, free: 0 }
  const added = maxVisits !== undefined && addNow > 0 ? Math.max(before, count + addNow - maxVisits) : before
  const free = freeBefore + addNow
  if (maxVisits !== undefined && count >= maxVisits + added) {
    const times = count === 1 ? 'once' : `${count} times`
    const stuck = `"${from}" already sent the work to "${route.to}" ${times}, which is the limit, and would again: ${picked?.reason ?? route.when}`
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
  return { to: route.to, when: route.when, why: picked?.reason, pullRequest: route.pullRequest, outcome: route.outcome }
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

/** The stages of a group as work moves through them, first to last. Routes that go back don't count. Every loop has a route with a limit,
 * so without those nothing goes back. */
export function stagesInOrder({ start, stages, parallel }: Group): Stage[] {
  if (parallel) return stages
  const seen = new Set<string>()
  const orderFrom = (first: Route[]): Stage[] => {
    const ordered: Stage[] = []
    const follow = (routes: Route[]) => {
      // A stage is added in front once everything after it is there.
      for (const { to } of routes.toReversed()) {
        const stage = stages.find(({ name }) => name === to)
        if (!stage || seen.has(to)) continue
        seen.add(to)
        follow(stage.to.filter(({ maxVisits }) => maxVisits === undefined))
        ordered.unshift(stage)
      }
    }
    follow(first)
    return ordered
  }
  const ordered = orderFrom(start)
  // One that only a route with a limit leads to comes right after the stage with that route.
  for (let at = 0; at < ordered.length; at++) ordered.splice(at + 1, 0, ...orderFrom(ordered[at]!.to))
  return ordered
}
