import { expect, it } from 'vitest'
import { issuesOf, wrongDecisions } from '../src/grouped.js'
import { ruleIn } from '../src/sources/findings.js'
import type { HistoryEntry, Task } from '../src/task.js'

it.each([
  ['Remove this import (java:S1128)', 'java:S1128'],
  ['Rule typescript:S1128\nhttps://rules.sonarsource.com/typescript/RSPEC-1128 S1128', 'typescript:S1128'],
  ['S1128 in a.ts', 'S1128'],
  ['java:S1128 and java:S1172', undefined],
  ['Nothing here, not even in ABCS1128 or S12', undefined],
])('finds the rule in %j', (text, rule) => {
  expect(ruleIn(text)).toBe(rule)
})

const decide = (issue: string, worth = true) => ({ issue, worth, why: 'x' })

it('needs one decision for each issue, and a sum that fits', () => {
  expect(wrongDecisions('d', { any: true, issues: [decide('a/b#1'), decide('a/b#2', false)] }, ['a/b#1', 'a/b#2'])).toEqual([])
  expect(wrongDecisions('d', { any: false, issues: [decide('a/b#1'), decide('a/b#1'), decide('a/b#3')] }, ['a/b#1', 'a/b#2'])).toEqual([
    '`d.issues` leaves out a/b#2.', "`d.issues` has a/b#3, which this task isn't about.", '`d.issues` has a/b#1 more than once.', '`d.any` must be true, because an issue is worth a change.',
  ])
})

it('shows the newest decision of each issue', () => {
  const task = { dedupeKey: 'github:a/b#1', title: 'Fix 2 issues', firstTitle: 'One', text: '', others: [{ key: 'github:a/b#2', title: 'Two', text: '' }] } as unknown as Task
  const said = (worth: boolean) => ({ type: 'visit.finished', visit: 'x#1', decides: 'd', output: { d: { any: true, issues: [decide('a/b#1'), decide('a/b#2', worth)] } } }) as unknown as HistoryEntry
  expect(issuesOf(task, [said(true), said(false)])).toMatchObject([{ name: 'a/b#1', title: 'One', decision: { worth: true } }, { name: 'a/b#2', title: 'Two', decision: { worth: false } }])
})
