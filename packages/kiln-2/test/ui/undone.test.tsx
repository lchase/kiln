import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { UndoneAlert } from '@/components/undone'
import { describeEntry } from '@/lib/task-view'
import type { HistoryEntry, HistoryEvent } from '../../src/task.js'

const history = (...events: HistoryEvent[]) => events.map((event, position) => ({ ...event, position, at: '2026-12-01T12:00:00.000Z' }) as HistoryEntry)
const show = (entries: HistoryEntry[]) => renderToStaticMarkup(<UndoneAlert id={1} repo="me/app" history={entries} />).replaceAll('<!-- -->', '')
const REVERTED: HistoryEvent = { type: 'pull_request.looked_back', undone: { how: 'reverted', commit: 'abcdef1234567890', by: 'Maria', at: '2026-12-01T12:00:00.000Z' } }

it('says on the task that its work was undone, and by whom', () => {
  expect(show(history(REVERTED))).toMatch(/Maria reverted it on .*with commit abcdef1\./)
  expect(show(history(REVERTED))).toContain('https://github.com/me/app/commit/abcdef1234567890')
  expect(show(history(REVERTED, { type: 'undone.excused', by: 'me', isExcused: true }))).toContain('Count it after all')
  expect(show(history({ type: 'pull_request.looked_back', undone: { how: 'rewritten' }, isFinal: true }))).toContain('Most of its lines were gone')
  expect(show(history(REVERTED, { type: 'pull_request.looked_back' }))).toBe('')
  expect(show([])).toBe('')
})

it('has a line in the history for each of it', () => {
  const lines = history(REVERTED, { type: 'pull_request.looked_back' }, { type: 'pull_request.looked_back', isFinal: true }, { type: 'undone.excused', by: 'me', isExcused: true }).map((entry) => describeEntry(entry)?.text)
  expect(lines.slice(1)).toEqual(['The revert was reverted, so the change is there again.', "Looked again after 30 days. The change wasn't undone.", "Said that undoing it wasn't Kiln's fault."])
})
