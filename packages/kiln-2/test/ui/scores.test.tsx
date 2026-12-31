import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FactoryVersion } from '../../src/factory-versions.js'
import { resultsOfScorer, type ScorerSummary, type ShownScore } from '../../src/scores.js'
import { aboutScorer, changeLabel, factsOf, passedLabel, pickScores, versionBars } from '../../ui/lib/scores-view.js'
import { ScoreList } from '../../ui/pages/scores.js'

const SCORER: ScorerSummary = { id: 'a', name: 'Build quality', stages: ['build'], labels: [{ value: 'approve', score: 1 }, { value: 'not_enough', score: 0.5 }, { value: 'block', score: 0 }], passingScore: 0.8, samplingRate: 50 }
let next = 0
const score = (more: Partial<ShownScore> = {}): ShownScore => ({ id: ++next, task: 1, title: 'Fix export', repo: 'me/app', visit: 'build#1', position: next, version: 'new1', scorer: SCORER, state: 'done', at: '2026-12-30T10:00:00Z', tries: 1, label: 'approve', reason: 'It is small.', usage: { tokens: 1, usd: 0.1 }, ...more })
const groups = [{ key: 'new1', title: 'Newer', versions: ['new1', 'new0'] }, { key: 'old', title: 'Older', versions: ['old'] }]
const many = (count: number, more: Partial<ShownScore>) => Array.from({ length: count }, () => score(more))

describe('the Scores page', () => {
  it('adds up what passed for each version, with your word before the agent’s', () => {
    const all = [score(), score({ version: 'new0', yours: { label: 'block', by: 'me', at: '' } }), score({ version: 'old', label: 'not_enough', yours: { label: 'not_enough', by: 'me', at: '' } }), score({ state: 'waiting', label: undefined, usage: undefined })]
    const results = resultsOfScorer(SCORER, all, groups)
    expect(passedLabel(results)).toBe('33% passed')
    expect(versionBars(results)).toMatchObject([{ name: 'Newer', value: '50% (1 of 2)', usual: 0.5, notable: 0.5 }, { name: 'Older', value: '0% (0 of 1)' }])
    expect(changeLabel(results)).toBe('50 points more on the newest version than on the one before. That may be chance.')
    expect(factsOf(results)).toEqual([['Labels', '1 approve, 1 not enough, 1 block'], ['You and the agent', 'You agreed with 1 of the 2 that you checked.'], ['Cost', '$0.30, or $0.10 a score'], ['Still to come', '1 score']])
  })

  it('knows a clear difference', () => {
    const results = resultsOfScorer(SCORER, [...many(12, {}), ...many(12, { version: 'old', label: 'block' })], groups)
    expect(changeLabel(results)).toContain('That is hardly chance')
  })

  it('leaves out scores from before the scorer was changed, but not their cost', () => {
    const results = resultsOfScorer(SCORER, [score(), score({ scorer: { ...SCORER, id: 'b' } })], groups)
    expect(results).toMatchObject({ older: 1, judged: 2, passed: 1 })
    expect(results.scores).toHaveLength(1)
    expect(factsOf(results).at(-1)).toEqual(['Left out', '1 score from before the scorer was changed'])
  })

  it('finds the scores that you ask for', () => {
    const [good, bad, corrected, waiting] = [score(), score({ label: 'block' }), score({ yours: { label: 'block', by: 'me', at: '' } }), score({ state: 'waiting', label: undefined })]
    const all = [good, bad, corrected, waiting]
    const shown = (name?: string) => pickScores(all, { shown: name })
    expect(shown()).toEqual(all)
    expect(shown('passed')).toEqual([good])
    expect(shown('failed')).toEqual([bad, corrected])
    expect(shown('unchecked')).toEqual([good, bad])
    expect(shown('disagreed')).toEqual([corrected])
    expect(pickScores(all, { scorer: 'Another' })).toEqual([])
  })

  it('shows every scorer and score, and what to do without any', () => {
    const versions: FactoryVersion[] = [{ version: 'new1', unfinished: 0, workings: 'w', name: 'Newer' }]
    const text = (node: React.ReactNode) => renderToStaticMarkup(node).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    const page = text(<ScoreList now={{ scorers: [SCORER], scores: [score()], waitsFor: 'It is full' }} versions={versions} />)
    expect(page).toContain('100% passed')
    expect(page).toContain('No work is scored for now It is full.')
    expect(page).toContain('Build quality · build in me/app · factory Newer')
    expect(aboutScorer(SCORER)).toBe('Stage Build · 50% of the work')
    expect(text(<ScoreList now={{ scorers: [], scores: [] }} versions={[]} />)).toContain('Your factory has no scorers')
  })
})
