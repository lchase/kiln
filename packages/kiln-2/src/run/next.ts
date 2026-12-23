import type { Gate, Group, WorkStage } from '../factory/types.js'
import type { HistoryEntry } from '../store.js'

export type NextStep =
  | { type: 'start'; visit: string; stage: WorkStage }
  /** Started and not finished: running, or cut off when Kiln stopped. */
  | { type: 'running'; visit: string; stage: WorkStage; runId: string }
  | { type: 'waiting'; visit: string; gate: Gate }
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
  let name = onlyTarget(workflow.start)
  while (name !== 'end') {
    const stage = workflow.stages.find((candidate) => candidate.name === name)
    if (stage?.kind !== 'work') throw new Error(`Kiln can't run the stage "${name}" yet`)

    // Without loops, a stage is visited once.
    const visit = `${name}#1`
    const started = history.find((entry) => entry.type === 'visit.started' && entry.visit === visit)
    if (started?.type !== 'visit.started') return { type: 'start', visit, stage }
    if (!history.some((entry) => entry.type === 'visit.finished' && entry.visit === visit)) {
      return { type: 'running', visit, stage, runId: started.runId }
    }

    const [gate] = stage.gates
    if (gate) return { type: 'waiting', visit, gate }
    name = onlyTarget(stage.to)
  }
  return { type: 'done' }
}

function onlyTarget(routes: Group['start']): string {
  const [route, ...others] = routes
  if (!route || others.length > 0) throw new Error("Kiln can't choose between routes yet")
  return route.to
}
