import type { Worker, WorkStage } from '../factory/types.js'
import type { HistoryEntry, Task } from '../store.js'

/** Everything an agent is told for one visit to a stage. It starts with no
 * memory of earlier stages, so their outputs are part of it. */
export function stagePrompt(task: Task, worker: Worker, stage: WorkStage, history: HistoryEntry[]): string {
  const earlier = history.flatMap((entry) =>
    entry.type === 'visit.finished' ? [`### ${entry.visit}\n\n${JSON.stringify(entry.output, null, 2)}`] : [],
  )
  const [artifact] = stage.artifacts
  const sections = [
    worker.prompt,
    `## Your stage: ${stage.displayName ?? stage.name}\n\n${stage.prompt}`,
    stage.inputs && `## What you are given\n\n${stage.inputs}`,
    `## The task: ${task.title}\n\n${task.text}`,
    earlier.length > 0 && `## What earlier stages produced\n\n${earlier.join('\n\n')}`,
    `## Rules\n\nYou are in a git worktree on this task's own branch. Stay in this folder and on this branch. ` +
      `Never push, and never open or comment on a pull request. Nobody can answer questions while you work.`,
    stage.outputs && `## What to produce\n\n${stage.outputs}`,
    artifact && `Give your final answer as "${artifact.name}", in the JSON format you were given.`,
  ]
  return sections.filter(Boolean).join('\n\n')
}
