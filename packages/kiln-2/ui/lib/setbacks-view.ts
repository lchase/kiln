// How the page about setbacks reads. No React in here, so tests can call it directly.
import type { Setback, SetbackKind, ShownSetback } from '../../src/setbacks.js'
import { SETBACK_KINDS } from '../../src/setbacks.js'
import { nameLabel, type Usage } from '../../src/task.js'
import type { Bar } from '@/components/chart'
import { costLabel, waitLabel } from '@/lib/task-view'

export const KIND_NAMES: Record<SetbackKind, string> = {
  stage: 'Sent back by a stage',
  you: 'Sent back by you',
  checks: 'Checks failed',
  refused: "Answer wasn't true",
  github: 'Checks failed on GitHub',
  comments: 'Comments on the pull request',
  asked: 'Had to ask you',
  help: 'Stuck or failed',
  lost: 'Came to nothing',
  score: 'Low score',
}

export interface WantedSetbacks {
  /** Undefined for all since the first task. */
  weeks?: number
  repo?: string
  kind?: string
  stage?: string
}

const WEEK_MS = 7 * 24 * 60 * 60_000

export const pickSetbacks = (all: ShownSetback[], { weeks, repo, kind, stage }: WantedSetbacks, now: Date): ShownSetback[] =>
  all.filter(
    (one) =>
      (weeks === undefined || Date.parse(one.at) >= now.getTime() - weeks * WEEK_MS) && (repo === undefined || one.repo === repo) && (kind === undefined || one.kind === kind) && (stage === undefined || one.stage === stage),
  )

/** Such as `Delivery / build`. */
export const stageLabel = (stage: string): string => stage.split('/').map((name, index) => (index === 0 ? nameLabel(name) : nameLabel(name).toLowerCase())).join(' / ')

/** Undefined when none of them has a cost. */
export function costOf(all: Pick<Setback, 'usage'>[]): Usage | undefined {
  const usages = all.flatMap(({ usage }) => usage ?? [])
  if (usages.length === 0) return undefined
  const usd = usages.flatMap((usage) => usage.usd ?? [])
  return { tokens: Math.round(usages.reduce((sum, { tokens }) => sum + tokens, 0)), ...(usd.length > 0 ? { usd: usd.reduce((sum, one) => sum + one, 0) } : {}) }
}

/** How often each kind came up, the most frequent first. */
export function kindBars(all: ShownSetback[]): Bar[] {
  return SETBACK_KINDS.flatMap((kind): Bar[] => {
    const some = all.filter((one) => one.kind === kind)
    const cost = costOf(some)
    return some.length === 0 ? [] : [{ key: kind, name: KIND_NAMES[kind], value: cost ? `${some.length}, ${costLabel(cost)}` : String(some.length), usual: some.length, notable: 0 }]
  }).sort((a, b) => b.usual - a.usual)
}

/** Such as `12 times in 5 tasks. The work after that cost $3.20.` */
export function sumLabel(all: ShownSetback[]): string {
  const tasks = new Set(all.map(({ task }) => task)).size
  const cost = costOf(all)
  return `${all.length === 1 ? 'Once' : `${all.length} times`} in ${tasks === 1 ? '1 task' : `${tasks} tasks`}.${cost ? ` What was lost, and the work it took to put things right, cost ${costLabel(cost)}.` : ''}`
}

/** The line below a setback. */
export function aboutSetback({ stage, repo, version, usage, waitedMs, kind }: ShownSetback, versionName?: string): string {
  return [
    ...(stage ? [stageLabel(stage)] : []),
    repo,
    ...(version ? [`factory ${versionName ?? version.slice(0, 7)}`] : []),
    ...(usage ? [`${costLabel({ ...usage, tokens: Math.round(usage.tokens) })} ${kind === 'lost' ? 'lost' : 'for the work after it'}`] : []),
    ...(waitedMs !== undefined ? [`waited ${waitLabel(waitedMs)} for you`] : []),
  ].join(' · ')
}
