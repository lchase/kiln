// How the Scores page reads. No React in here, so tests can call it directly.
import { hasPassed, labelOf, passes, type ScorerResults, type ScorerSummary, type ShownScore, type VersionGroup } from '../../src/scores.js'
import { nameLabel } from '../../src/task.js'
import type { Bar } from '@/components/chart'
import { costLabel, visitLabel, type Tone } from '@/lib/task-view'
import type { VersionRow } from '@/lib/versions-view'

/** How many of the newest versions have a bar. */
const BARS = 4

const percent = (part: number, all: number) => `${Math.round((part / all) * 100)}%`
export const scoresLabel = (count: number) => (count === 1 ? '1 score' : `${count} scores`)

export const groupsOf = (rows: VersionRow[]): VersionGroup[] => rows.map(({ key, title, versions }) => ({ key, title, versions: versions.map(({ version }) => version) }))

/** Such as `Stage Build, half of the work, passes from 0.8`. */
export function aboutScorer({ stages, workers, samplingRate, model }: ScorerSummary): string {
  const names = (one: string, all: string[]) => `${all.length === 1 ? one : `${one}s`} ${all.map(nameLabel).join(', ')}`
  const what = stages ? names('Stage', stages) : workers ? names('Worker', workers) : 'Whole tasks'
  const share = samplingRate === 0 ? 'turned off' : samplingRate === 100 ? 'all of the work' : `${samplingRate}% of the work`
  return [what, share, ...(model ? [model] : [])].join(' · ')
}

export const passedLabel = ({ passed, scores }: Pick<ScorerResults, 'passed' | 'scores'>): string => (scores.length === 0 ? 'No score yet' : `${percent(passed, scores.length)} passed`)

export const versionBars = ({ versions }: ScorerResults): Bar[] =>
  versions.slice(0, BARS).map(({ group, passed, count }) => ({ key: group.key, name: group.title, value: `${percent(passed, count)} (${passed} of ${count})`, usual: passed / count, notable: 1 - passed / count }))

/** What the newest version did against the one before. Undefined when there is only one. */
export function changeLabel({ change }: ScorerResults): string | undefined {
  if (!change) return undefined
  if (change.points === 0) return 'The newest two versions passed as often.'
  const size = `${Math.abs(change.points)} ${Math.abs(change.points) === 1 ? 'point' : 'points'} ${change.points > 0 ? 'more' : 'less'} on the newest version than on the one before.`
  return `${size} ${change.isClear ? 'That is hardly chance, but the tasks may have been different.' : 'That may be chance.'}`
}

/** The lines below the chart: what the labels were, how often you agree, and what it cost. */
export function factsOf({ labels, checked, agreed, usage, judged, older, waiting, failed }: ScorerResults): [string, string][] {
  const known = labels.filter(({ count }) => count > 0)
  return [
    ...(known.length > 0 ? [['Labels', known.map(({ label, count }) => `${count} ${nameLabel(label.value).toLowerCase()}`).join(', ')] as [string, string]] : []),
    ['You and the agent', checked === 0 ? 'You checked none yet.' : `You agreed with ${agreed} of the ${checked} that you checked.`],
    ...(judged > 0 ? [['Cost', `${costLabel(usage)}, or ${costLabel({ tokens: usage.tokens / judged, ...(usage.usd !== undefined ? { usd: usage.usd / judged } : {}) })} a score`] as [string, string]] : []),
    ...(waiting > 0 ? [['Still to come', scoresLabel(waiting)] as [string, string]] : []),
    ...(failed > 0 ? [["Couldn't be made", scoresLabel(failed)] as [string, string]] : []),
    ...(older > 0 ? [['Left out', `${scoresLabel(older)} from before the scorer was changed`] as [string, string]] : []),
  ]
}

export const SHOWN = [['failed', 'Not passed'], ['passed', 'Passed'], ['unchecked', 'Not checked by you'], ['disagreed', 'You disagreed']] as [string, string][]

/** The scores that the lists on the page ask for. */
export function pickScores(all: ShownScore[], { scorer, shown }: { scorer?: string; shown?: string }): ShownScore[] {
  return all.filter((score) => {
    if (scorer !== undefined && score.scorer.name !== scorer) return false
    if (shown === undefined) return true
    if (score.state !== 'done') return false
    if (shown === 'unchecked') return !score.yours
    if (shown === 'disagreed') return score.yours !== undefined && score.yours.label !== score.label
    return hasPassed(score) === (shown === 'passed')
  })
}

export function scoreBadge(score: ShownScore): { label: string; tone: Tone } {
  const label = labelOf(score)
  if (label !== undefined) return { label: nameLabel(label), tone: passes(score.scorer, label) ? 'pass' : 'changes' }
  if (score.state === 'failed') return { label: "Couldn't be made", tone: 'destructive' }
  return score.state === 'running' ? { label: 'Being scored', tone: 'live' } : { label: 'Still to come', tone: 'outline' }
}

/** What it is about, such as `Build in me/app`. */
export const placeLabel = ({ visit, repo }: ShownScore): string => `${visit === undefined ? 'The whole task' : visitLabel(visit)} in ${repo}`
