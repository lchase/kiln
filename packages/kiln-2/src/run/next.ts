import type { Group, WorkStage } from '../factory/types.js'
import type { HistoryEntry } from '../store.js'

/** A question the task waits on. */
export interface Approval {
  /** Such as `plan#1/plan_ok`. */
  visit: string
  /** The visit whose output is to be judged. */
  about: string
  question: string
}

export type NextStep =
  | { type: 'start'; visit: string; stage: WorkStage }
  /** Started and not finished: running, or cut off when Kiln stopped. */
  | { type: 'running'; visit: string; stage: WorkStage; runId: string }
  /** `opened` is false until the approval is in the history. */
  | { type: 'waiting'; approval: Approval; opened: boolean }
  | { type: 'done' }

/**
 * Works out what comes next by replaying a task's history over its workflow.
 * The same history always gives the same answer, and nothing else is
 * remembered, so a restart needs no recovery of its own.
 *
 * Only follows straight workflows so far. A task on any other is refused
 * before it starts, through the factory's `notYet` list.
 */
export function nextStep(workflow: Group, history: HistoryEntry[]): NextStep {
  for (const stage of stagesInOrder(workflow)) {
    // Without loops, a stage is visited once.
    const visit = `${stage.name}#1`
    const started = history.find((entry) => entry.type === 'visit.started' && entry.visit === visit)
    if (started?.type !== 'visit.started') return { type: 'start', visit, stage }
    if (!history.some((entry) => entry.type === 'visit.finished' && entry.visit === visit)) {
      return { type: 'running', visit, stage, runId: started.runId }
    }

    for (const gate of stage.gates) {
      const approval = { visit: `${visit}/${gate.name}`, about: visit, question: gate.prompt }
      const has = (type: 'approval.opened' | 'approval.answered') =>
        history.some((entry) => entry.type === type && entry.visit === approval.visit)
      // A rejected task has ended, so an answer here is always a yes.
      if (!has('approval.answered')) return { type: 'waiting', approval, opened: has('approval.opened') }
    }
  }
  return { type: 'done' }
}

/** The stages of a straight workflow, first to last. Throws on any other. */
export function stagesInOrder(workflow: Group): WorkStage[] {
  const stages: WorkStage[] = []
  for (let name = onlyTarget(workflow.start); name !== 'end'; ) {
    const stage = workflow.stages.find((candidate) => candidate.name === name)
    if (stage?.kind !== 'work') throw new Error(`Kiln can't run the stage "${name}" yet`)
    stages.push(stage)
    name = onlyTarget(stage.to)
  }
  return stages
}

function onlyTarget(routes: Group['start']): string {
  const [route, ...others] = routes
  if (!route || others.length > 0) throw new Error("Kiln can't choose between routes yet")
  return route.to
}
