import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { aboutSetback, kindBars, pickSetbacks, sumLabel } from '@/lib/setbacks-view'
import { SetbackList } from '@/pages/setbacks'
import type { ShownSetback } from '../../src/setbacks.js'

const NOW = new Date()
let next = 0
const setback = (more: Partial<ShownSetback> = {}): ShownSetback => ({ id: `${++next}-stage`, task: 1, kind: 'stage', at: NOW.toISOString(), stage: 'delivery/review', version: 'abcdef123', reason: 'Review found something', troubles: [], title: 'Add export', repo: 'me/app', source: 'github', usage: { tokens: 10, usd: 1.5 }, ...more })
const show = (all: ShownSetback[]) => {
  vi.stubGlobal('location', { search: '', pathname: '/results/setbacks' })
  return renderToStaticMarkup(<SetbackList all={all} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}
afterEach(() => {
  vi.unstubAllGlobals()
})

it('adds up each kind, the most frequent first', () => {
  const all = [setback({ kind: 'asked', usage: undefined, waitedMs: 120_000 }), setback(), setback({ task: 2 })]
  expect(kindBars(all).map(({ name, value }) => [name, value])).toEqual([['Sent back by a stage', '2, $3.00'], ['Had to ask you', '1']])
  expect(sumLabel(all)).toBe('3 times in 2 tasks. What was lost, and the work it took to put things right, cost $3.00.')
  expect(aboutSetback(all[0]!)).toBe('Delivery / review · me/app · factory abcdef1 · waited 2m for you')
  expect(aboutSetback(all[1]!, 'Opus review')).toBe('Delivery / review · me/app · factory Opus review · $1.50 for the work after it')
})

it('finds those that you ask for', () => {
  const old = setback({ at: new Date(NOW.getTime() - 40 * 24 * 3_600_000).toISOString() })
  const checks = setback({ kind: 'checks', stage: 'build', repo: 'me/other' })
  const all = [checks, old]
  expect(pickSetbacks(all, { weeks: 4 }, NOW)).toEqual([checks])
  expect(pickSetbacks(all, { repo: 'me/app' }, NOW)).toEqual([old])
  expect(pickSetbacks(all, { kind: 'checks', stage: 'build' }, NOW)).toEqual([checks])
})

it('lists them, and says so when there are none', () => {
  const page = show([setback({ troubles: [{ text: 'No default' }, { text: 'Slow' }] }), setback({ kind: 'checks', reason: '`npm test` failed' })])
  expect(page).toContain('The 2 things it was about')
  expect(page).toContain('Checks failed Add export `npm test` failed')
  expect(page).toContain('2 times in 1 task')
  expect(show([])).toContain('Nothing went wrong so far')
})
