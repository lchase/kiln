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
    finished('delivery#1/test#2', { tests: { failed: 0, output: 'use this' } }),
    finished('finish#1', { text: 'The export button works again.' }),
  ])
  expect(title).toBe('Fix export')
  expect(body.startsWith('Closes me/app#12\n\nThe export button works again.\n\n<details>\n<summary>Build</summary>\n\nExports work.')).toBe(true)
  expect(body).toContain('<summary>Test</summary>\n\n**Tests**\n\n- **Failed:** 0\n- **Output:** use this')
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

it('lays a plan out as lists, with the same care for names and numbers in it', () => {
  const plan = { steps: ['Ask @ann about #7', 'Run:\n\n```sh\nnpm i @types/node\n```'], files_to_change: [], notes: { risk: 'low' } }
  const { body } = describeIt([finished('delivery#1/build#1', { plan }), finished('finish#1', { text: 'Done.' })])
  expect(body.replaceAll('\u200B', '')).toContain(
    '**Plan**\n\n- **Steps:**\n\n  - Ask @ann about #7\n  - Run:\n\n    ```sh\n    npm i @types/node\n    ```\n- **Files to change:** None\n- **Notes:**\n\n  - **Risk:** low',
  )
  expect(body).toContain('npm i @types/node')
  expect(body).not.toMatch(/@ann|#7/)
})

it('gives each finding one bullet, with its facts on one line', () => {
  const problem = 'A callout with an unknown type loses its first line, so the text that the writer put there is gone.'
  const findings = [
    { severity: 'P2', file: 'src/callouts.ts', line: 12, problem, fix: 'Keep the line.' },
    { severity: 'P2', file: 'src/@ann.ts', line: 3, problem: 'Two things:\n\n- one\n- two', files: ['a.png', 'b.png'] },
  ]
  const { body } = describeIt([finished('delivery#1/build#1', { findings }), finished('finish#1', { text: 'Done.' })])
  expect(body.replaceAll('\u200B', '')).toContain(
    `**Findings**\n\n- **Severity:** P2 · **File:** src/callouts.ts · **Line:** 12\n\n  **Problem:** ${problem}\n\n  **Fix:** Keep the line.\n` +
      '- **Severity:** P2 · **File:** src/@ann.ts · **Line:** 3\n\n  **Problem:**\n\n  Two things:\n\n  - one\n  - two\n\n  **Files:**\n\n  - a.png\n  - b.png',
  )
  expect(body).not.toMatch(/- - |@ann/)
})

it('lays out every item of a list the same way, also when a text is short in only one', () => {
  const criteria = [
    { id: 'C1', text: 'Clicking a chip opens a small field with its text, and the text in it is selected.' },
    { id: 'C2', text: 'Empty text removes the chip.' },
  ]
  const { body } = describeIt([finished('delivery#1/build#1', { criteria }), finished('finish#1', { text: 'Done.' })])
  expect(body).toContain(`- **Id:** C1\n\n  **Text:** ${criteria[0]!.text}\n- **Id:** C2\n\n  **Text:** Empty text removes the chip.`)
})

it('says how the checks went, or that there were none', () => {
  const changed = { ...finished('delivery#1/build#1', { text: 'Built.' }), commit: 'c1' } as HistoryEntry
  const results = [{ command: 'npm test', exitCode: 0, output: '' }]
  const checked = { type: 'checks.finished', visit: 'delivery#1/build#1', results } as HistoryEntry
  expect(describeIt([changed]).body).toContain('**Checks:** Kiln ran none on this change.')
  expect(describeIt([changed, checked]).body).toContain('**Checks**, run by Kiln on a fresh copy:\n\n- `npm test` passed')
  const tried = { ...checked, newTests: { result: 'unproven', results } } as HistoryEntry
  expect(describeIt([changed, tried]).body).toContain("- `npm test` passed\n\n**New tests:** They also pass without this change, so they don't show that it works.")
})

it('names tests that were removed or skipped, with their text only as code', () => {
  const testChanges = { removed: [{ file: 'a.test.ts', line: 3, text: 'expect(`@ann #1`)' }], skipped: [{ file: 'a.test.ts', line: 9, text: 'it.skip(' }], checkFiles: ['package.json'] }
  const { body } = describeIt([{ ...finished('delivery#1/build#1', { text: 'Built.' }), commit: 'c1', testChanges } as HistoryEntry])
  expect(body).toContain('- Test lines that were removed or changed:\n  - `` a.test.ts:3  expect(`@ann #1`) ``\n- Tests that are skipped now:\n  - `a.test.ts:9  it.skip(`\n- Changed files that decide what is checked:\n  - `package.json`')
})
