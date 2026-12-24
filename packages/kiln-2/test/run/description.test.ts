import { expect, it } from 'vitest'
import { describePullRequest } from '../../src/run/description.js'
import type { HistoryEntry, Task } from '../../src/task.js'
import { copyExample } from '../factory/helpers.js'

const WORKFLOW = copyExample('delivery').load().workflow!
const TASK = { title: 'Fix export', source: 'github', dedupeKey: 'github:me/app#12', url: 'https://github.com/me/app/issues/12' } as Task
const finished = (visit: string, output: Record<string, unknown>) => ({ type: 'visit.finished', visit, output }) as HistoryEntry
const describeIt = (history: HistoryEntry[], task = TASK) => describePullRequest(task, WORKFLOW, history)

it('closes the issue, starts with what the last stage wrote, and adds the newest result of the others', () => {
  const { title, body } = describeIt([
    finished('delivery#1/build#1', { text: 'First try.' }),
    finished('delivery#1/build#2', { text: 'Exports work.' }),
    finished('delivery#1/test#2', { tests: { failed: 0, output: 'use ``` here' } }),
    finished('finish#1', { text: 'The export button works again.' }),
  ])
  expect(title).toBe('Fix export')
  expect(body.startsWith('Closes me/app#12\n\nThe export button works again.\n\n<details>\n<summary>build</summary>\n\nExports work.')).toBe(true)
  expect(body).toContain('<summary>test</summary>\n\n**tests**\n\n````json\n{\n  "failed": 0')
  expect(body).not.toContain('First try.')
})

it('links a ticket from elsewhere, and nothing for a task that you added', () => {
  const history = [finished('finish#1', { text: 'Done.' })]
  expect(describeIt(history, { ...TASK, source: 'jira', dedupeKey: 'jira:K-1', url: 'https://jira.example.com/K-1' }).body).toBe('Ticket: https://jira.example.com/K-1\n\nDone.')
  expect(describeIt(history, { ...TASK, source: 'manual', dedupeKey: 'manual:x', url: undefined }).body).toBe('Done.')
})

it("keeps an agent's text from notifying people and closing other issues", () => {
  const text = 'Thanks @ann. Fixes #7, closes me/other#8, fixes GH-9 and https://github.com/me/app/issues/10.\n\nUse `@types/node` and:\n\n```sh\nnpm i @types/node # 1\n```\n\nResolves #11'
  const { body } = describeIt([finished('finish#1', { text })])
  const own = body.replace('Closes me/app#12', '')
  const outside = own.replace(/```[\s\S]*?```|`[^`]*`/g, '')
  expect(outside).not.toMatch(/@\w|#\d|GH-\d|\/\/github\.com/)
  expect(own).toContain('`@types/node`')
  expect(own).toContain('npm i @types/node # 1')
})

it("stays within GitHub's limit", () => {
  const long = 'x'.repeat(20_000)
  const history = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => finished(`${name}#1`, { text: long }))
  const { body } = describeIt(history)
  expect(body.length).toBeLessThan(65_536)
  expect(body).toContain('(shortened)')
  expect(body).toContain('The rest is too long to show here.')
})
