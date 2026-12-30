// What an agent said about finished work, and what that adds up to. The page and the server both use it, so nothing here may need Node.js.
import { compareShares } from './compare.js'
import type { Scorer, ScoreLabel } from './factory/types.js'
import type { Task, Usage } from './task.js'

/** A scorer of the factory, without its text. */
export interface ScorerSummary extends Omit<Scorer, 'rubric'> {
  /** Names what it judges by. Another text, label or model makes another one, and scores of the two don't compare. */
  id: string
}

/** One score, or one that is still to come. */
export interface Score {
  id: number
  task: number
  /** The visit whose work it is about. Missing for a whole task. */
  visit?: string
  /** The place in the history where that work was finished. */
  position: number
  /** The factory version that did the work. */
  version: string
  scorer: ScorerSummary
  state: 'waiting' | 'running' | 'done' | 'failed'
  /** When its state last changed. */
  at: string
  /** How often an agent was started for it. */
  tries: number
  /** The agent's work, while it runs. */
  runId?: string
  /** What the agent said, once it is done. */
  label?: string
  reason?: string
  /** Why it failed. */
  problem?: string
  /** What all tries cost. */
  usage?: Usage
  /** What you say. The same label means that you agree. */
  yours?: { label: string; by: string; at: string }
}

/** A score as the page gets it. */
export interface ShownScore extends Score, Pick<Task, 'repo'> {
  title: string
}

export interface ScoresNow {
  /** Those of the factory as it is now. */
  scorers: ScorerSummary[]
  /** Newest first. */
  scores: ShownScore[]
  /** Why none starts now, although some wait. */
  waitsFor?: string
}

/** What counts: yours when you gave one. */
export const labelOf = ({ label, yours }: Pick<Score, 'label' | 'yours'>): string | undefined => yours?.label ?? label

export const passes = ({ labels, passingScore }: Pick<ScorerSummary, 'labels' | 'passingScore'>, label: string): boolean => (labels.find(({ value }) => value === label)?.score ?? 0) >= passingScore

/** Whether the work was good enough. Undefined as long as nobody has said. */
export function hasPassed(score: Pick<Score, 'label' | 'yours' | 'scorer'>): boolean | undefined {
  const label = labelOf(score)
  return label === undefined ? undefined : passes(score.scorer, label)
}

/** Versions of the factory that do the work in the same way. */
export interface VersionGroup {
  key: string
  title: string
  versions: string[]
}

export interface VersionShare {
  group: VersionGroup
  passed: number
  count: number
}

export interface ScorerResults {
  /** Those that count: made with the scorer as it is now. */
  scores: ShownScore[]
  passed: number
  /** Made before its text, labels or model were changed. */
  older: number
  waiting: number
  failed: number
  labels: { label: ScoreLabel; count: number; passes: boolean }[]
  /** In the order of `groups`, without those that have no score. */
  versions: VersionShare[]
  /** The first of `versions` against the second. */
  change?: { points: number; isClear: boolean }
  /** How many you checked, and with how many of those you agreed. */
  checked: number
  agreed: number
  /** What all of them cost, also older and failed ones, and how many agents that was. */
  usage: Usage
  judged: number
}

/** `groups` has the newest first. */
export function resultsOfScorer(scorer: ScorerSummary, all: ShownScore[], groups: VersionGroup[]): ScorerResults {
  const own = all.filter((score) => score.scorer.name === scorer.name)
  const done = own.filter(({ state }) => state === 'done')
  const scores = done.filter((score) => score.scorer.id === scorer.id)
  const isGood = (score: ShownScore) => hasPassed(score) === true
  const versions = groups.flatMap((group): VersionShare[] => {
    const some = scores.filter(({ version }) => group.versions.includes(version))
    return some.length > 0 ? [{ group, passed: some.filter(isGood).length, count: some.length }] : []
  })
  const [now, before] = versions
  const checked = scores.filter(({ yours }) => yours)
  const paid = own.flatMap(({ usage }) => usage ?? [])
  const usd = paid.flatMap(({ usd: one }) => one ?? [])
  return {
    scores,
    passed: scores.filter(isGood).length,
    older: done.length - scores.length,
    waiting: own.filter(({ state }) => state === 'waiting' || state === 'running').length,
    failed: own.filter(({ state }) => state === 'failed').length,
    labels: scorer.labels.map((label) => ({ label, count: scores.filter((score) => labelOf(score) === label.value).length, passes: label.score >= scorer.passingScore })),
    versions,
    ...(now && before ? { change: { points: Math.round((now.passed / now.count) * 100) - Math.round((before.passed / before.count) * 100), isClear: compareShares([now.passed, before.passed], [now.count, before.count]).isClear } } : {}),
    checked: checked.length,
    agreed: checked.filter(({ label, yours }) => yours!.label === label).length,
    usage: { tokens: paid.reduce((sum, { tokens }) => sum + tokens, 0), ...(usd.length > 0 ? { usd: usd.reduce((sum, one) => sum + one, 0) } : {}) },
    judged: paid.length,
  }
}
