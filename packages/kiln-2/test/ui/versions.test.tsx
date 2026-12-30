import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newerTools, numbersOf, ranWithLabel, rowsOf, rowWith } from '@/lib/versions-view'
import { Comparison, VersionList } from '@/pages/versions'
import type { FactoryVersion } from '../../src/factory-versions.js'
import type { FinishedTask } from '../../src/results.js'
import type { TaskRecord } from '../../src/task.js'

const HOUR = 3_600_000
let id = 0
function finished(factoryVersion: string, result: TaskRecord['result'], usd: number, { day = 1, claudeCode = '2.1.0', models = ['claude-opus-5-5'] } = {}): FinishedTask {
  return {
    id: ++id, title: `Task ${id}`, repo: 'me/app', source: 'github', factoryVersion, work: 'change',
    record: {
      result, endedAt: new Date(2026, 11, day, 12).toISOString(), usage: { tokens: 1000, usd }, unknownCosts: 0, workMs: HOUR, totalMs: 2 * HOUR, yourMs: HOUR,
      steppedIn: { approvals: 1, questions: 1, help: 0, sentBack: 0 }, wentBack: 0, rounds: 0, ranWith: { models, claudeCode: [claudeCode], kiln: [] },
    },
  }
}
const version = (name: string, workings: string, more: Partial<FactoryVersion> = {}): FactoryVersion => ({ version: name.padEnd(16, '0'), workings, unfinished: 0, since: '2026-12-01T00:00:00.000Z', ...more })
const A = version('aaaaaaa', '1')
const B = version('bbbbbbb', '1', { before: A.version, changes: [{ text: 'me/app: other checks', isSetup: true }], name: 'Two checks' })
const C = version('ccccccc', '2', { before: B.version, changes: [{ text: 'Review: opus instead of sonnet' }], isCurrent: true, unfinished: 2 })
const TASKS = [finished(A.version, 'merged', 2), finished(B.version, 'closed', 2), finished(C.version, 'merged', 3)]

const show = (page: React.ReactNode) => {
  vi.stubGlobal('location', { search: '', pathname: '/results/versions' })
  return renderToStaticMarkup(page).replaceAll('<!-- -->', '')
}
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the versions of the factory', () => {
  it('count as one when only the setup of a repository is different, unless you want them apart', () => {
    const rows = rowsOf([A, B, C], TASKS)
    expect(rows.map(({ key, title, tasks }) => [key, title, tasks.length])).toEqual([[C.version, 'ccccccc', 1], [B.version, 'Two checks', 2]])
    expect(rowWith(rows, A.version)).toBe(rows[1])
    expect(rowsOf([A, B, C], TASKS, true).map(({ title }) => title)).toEqual(['ccccccc', 'Two checks', 'aaaaaaa'])
  })

  it('have the same numbers as the Results page, each with its count of tasks', () => {
    const numbers = numbersOf(TASKS.slice(0, 2))
    expect(numbers.get('cost')).toMatchObject({ value: '$4.00', count: '1 merged', usual: 2, notable: 2 })
    expect(numbers.get('merged')).toMatchObject({ value: '50%', count: '1 of 2' })
    expect(numbers.get('steps')).toMatchObject({ value: '2 per change', count: '2 changes', usual: 1, notable: 1 })
    expect(numbers.get('time')).toMatchObject({ value: '2h 0m', count: '1 merged', usual: HOUR, notable: HOUR })
    expect([...numbersOf([]).values()]).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('say when a newer model or Claude Code came under the same version', () => {
    const tasks = [finished('a', 'merged', 1, { day: 5, claudeCode: '2.2.0', models: ['claude-opus-5-6', 'claude-sonnet-5-6'] }), finished('a', 'merged', 1, { day: 2 }), finished('a', 'merged', 1, { day: 3 })]
    expect(newerTools(tasks)).toEqual(['Claude Code: 2.1.0 for 2 tasks, 2.2.0 for 1 task since Dec 5', 'Model: claude-opus-5-5 for 2 tasks, claude-opus-5-6 for 1 task since Dec 5'])
    // Two kinds of model side by side are nothing new.
    expect(newerTools([finished('a', 'merged', 1), finished('a', 'merged', 1, { models: ['claude-sonnet-5-6'] })])).toEqual([])
    expect(ranWithLabel(tasks, 'models')).toBe('claude-opus-5-5, claude-opus-5-6, claude-sonnet-5-6')
  })

  it('show what changed, their numbers and a link to compare them', () => {
    const html = show(<VersionList versions={[A, B, C]} all={TASKS} onRenamed={() => {}} />)
    expect(html).toContain('Review: opus instead of sonnet')
    expect(html).toContain('$3.00 (1 merged)')
    expect(html).toContain('2 not ended')
    expect(html).toContain('2 versions that differ only in scorers or in the setup of repositories')
    expect(html).toContain(`href="/results/versions/compare?from=${B.version}&amp;to=${C.version}"`)
    expect(html).not.toContain('me/app: other checks')
    expect(show(<VersionList versions={[]} all={[]} onRenamed={() => {}} />)).toContain('No version yet')
  })

  it('compares two of them, the last two at first', () => {
    const html = show(<Comparison versions={[A, B, C]} tasks={TASKS} />)
    expect(html).toContain('With the tasks of versions that differ only')
    expect(html).toContain('$4.00')
    // These two count as one, so here each has only its own tasks.
    const apart = show(<Comparison versions={[A, B]} tasks={TASKS} />)
    expect(apart).toContain('$2.00')
    expect(apart).not.toContain('$4.00')
    expect(show(<Comparison versions={[A]} tasks={[]} />)).toContain('There are no two versions to compare yet.')
  })
})
