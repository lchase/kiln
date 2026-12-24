import type { Worker, WorkStage } from '../factory/types.js'
import type { HistoryEntry, Task } from '../store.js'
import type { Arrival } from './next.js'

/** Everything an agent is told for one visit to a stage. It starts with no
 * memory of earlier stages, so their outputs are part of it. */
export function stagePrompt(task: Task, worker: Worker, stage: WorkStage, history: HistoryEntry[], { sentBack, retryOf, note }: Arrival = {}): string {
  const earlier = newest(history).flatMap((entry) => {
    if (entry.type === 'visit.finished') return [`### ${entry.visit}\n\n${JSON.stringify(entry.output, null, 2)}`]
    if (entry.type === 'approval.answered' && entry.note) {
      return [`### ${entry.visit}\n\n${entry.answer === 'revise' ? 'Sent back' : 'Approved'}, with this note: ${entry.note}`]
    }
    return []
  })
  const [artifact] = stage.artifacts
  const sections = [
    worker.prompt,
    `## Your stage: ${stage.displayName ?? stage.name}\n\n${stage.prompt}`,
    stage.inputs && `## What you are given\n\n${stage.inputs}`,
    `## The task: ${task.title}\n\n${task.text}`,
    sentBack &&
      `## Why this comes back to you\n\nThis work was done before, and ${sentBack.from} sent it back: ${sentBack.reason}\n\n` +
        `The earlier changes are still in this folder. Fix what was wrong, and keep the rest.`,
    retryOf &&
      `## This stage is done again\n\n${retryOf.visit} ${retryOf.reason === undefined ? "ended, but the task couldn't go on from there" : `failed: ${retryOf.reason}`}\n\n` +
        `It may have left unfinished changes in this folder. Look at them first, then do the whole stage.`,
    note && `## A note for you\n\nFrom the person this work is for:\n\n${note}`,
    earlier.length > 0 && `## What earlier stages produced\n\n${earlier.join('\n\n')}`,
    `## Rules\n\nYou are in a git worktree on this task's own branch. Stay in this folder. ` +
      `Don't commit: git is read-only here, and Kiln commits your changes when you are done. ` +
      (task.baseCommit ? `\`git diff ${task.baseCommit}\` shows everything this task has changed so far, except new files. ` : '') +
      `Never push, and never open or comment on a pull request. Nobody can answer questions while you work.`,
    stage.outputs && `## What to produce\n\n${stage.outputs}`,
    artifact && `Give your final answer as "${artifact.name}", in the JSON format you were given.`,
  ]
  return sections.filter(Boolean).join('\n\n')
}

/** Only the last round of each stage and approval. What came before is out of date. */
export function newest(history: HistoryEntry[]): HistoryEntry[] {
  const last = new Map<string, HistoryEntry>()
  for (const entry of history) {
    if (entry.type !== 'visit.finished' && entry.type !== 'approval.answered') continue
    const key = entry.visit.replaceAll(/#\d+/g, '')
    last.delete(key)
    last.set(key, entry)
  }
  return [...last.values()]
}
