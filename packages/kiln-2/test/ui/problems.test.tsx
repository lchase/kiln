import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ImprovementSection } from '@/components/improvement'
import { effectLabel, groupedLabel, noPatternLabel } from '@/lib/problems-view'
import { Problem, ProblemList } from '@/pages/problems'
import type { Improvement, ImprovementDetails } from '../../src/improvements.js'
import type { Finding, ProblemsNow, ShownProblem } from '../../src/problems.js'

const NOW = new Date()
const at = NOW.toISOString()
const problem = (more: Partial<ShownProblem> = {}): ShownProblem => ({ id: 1, name: 'Empty lists are not tested', description: 'Tests miss them.', at, standing: 'often', times: 4, tasks: [1, 2, 3].map((id) => ({ id, title: `Task ${id}` })), first: at, last: at, usage: { tokens: 10, usd: 4.5 }, ...more })
const now = (more: Partial<ProblemsNow> = {}): ProblemsNow => ({ problems: [], left: 0, ended: 12, ...more })
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const list = (all: ProblemsNow) => text(renderToStaticMarkup(<ProblemList all={all} />))

it('shows what comes up often, and keeps the rest out of the way', () => {
  const page = list(now({ problems: [problem(), problem({ id: 2, name: 'Rare', standing: 'few', times: 1, tasks: [{ id: 1, title: 'Task 1' }] }), problem({ id: 3, name: 'Old', standing: 'quiet' }), problem({ id: 4, name: 'Mine', standing: 'none' })] }))
  expect(page).toContain('Empty lists are not tested')
  expect(page).toContain('4 times in 3 tasks')
  expect(page).toContain('$4.50')
  expect(page).not.toContain('Rare')
  for (const title of ['Too seldom to tell (1)', 'come up lately (1)', 'No problem, as you said (1)']) expect(page).toContain(title)
  expect(page).not.toContain('No pattern')
})

it('says when there is no pattern to see', () => {
  expect(noPatternLabel(now({ ended: 0 }))).toMatch(/^No task has ended/)
  expect(noPatternLabel(now({ ended: 2, left: 1 }))).toMatch(/^Only 2 tasks have ended/)
  expect(noPatternLabel(now({ left: 3 }))).toMatch(/^Nothing is grouped yet/)
  expect(noPatternLabel(now())).toMatch(/^Nothing went wrong/)
  const few = [problem({ standing: 'few' })]
  expect(noPatternLabel(now({ ended: 5, problems: few }))).toBe('Nothing comes up in 3 different tasks yet. With 5 finished tasks, there may be too few to see a pattern.')
  expect(noPatternLabel(now({ problems: few }))).toContain('no pattern shows')
  expect(noPatternLabel(now({ problems: [problem()] }))).toBeUndefined()
})

it('says how the grouping goes', () => {
  const grouping = { state: 'running' as const, by: 'me', at, placed: 0, added: 0 }
  expect(list(now({ left: 3, grouping }))).toContain('It has 3 findings left')
  expect(list(now({ left: 3, grouping, waitsFor: "Claude's weekly limit is used up" }))).toContain('It goes on by itself')
  expect(list(now({ grouping: { ...grouping, state: 'failed', problem: 'No sandbox.' } }))).toContain('No sandbox.')
  expect(groupedLabel(now({ grouping: { ...grouping, state: 'done', endedAt: at, placed: 1, added: 0, usage: { tokens: 1, usd: 0.4 } } }), NOW)).toMatch(/: 1 finding, no new problem, for \$0\.40$/)
})

it('shows what belongs to a problem', () => {
  const finding: Finding = { key: '1/5-stage/0', setback: { id: '5-stage', task: 1, kind: 'stage', at, stage: 'review', reason: 'Two things', troubles: [{ text: 'No default' }, { text: 'Slow' }], title: 'Add export', repo: 'me/app', source: 'github' }, trouble: { text: 'No default', place: 'src/a.ts:3' }, usage: { tokens: 5, usd: 0.75 } }
  const page = text(renderToStaticMarkup(<Problem details={{ problem: problem({ isNone: { by: 'me', at } }), findings: [{ ...finding, by: 'lchase' }], others: [] }} />))
  for (const part of ['No default', 'src/a.ts:3', 'Add export', '$0.75', 'put here by lchase', 'You said that this is no problem', 'It is a problem after all']) expect(page).toContain(part)
  expect(page).not.toContain('Slow')
})

describe('a suggestion', () => {
  const improvement: Improvement = { id: 7, problem: 1, state: 'ready', by: 'me', at, endedAt: at, base: 'a', version: 'b', why: 'Nobody told the builder.', seen: [1, 3], kept: [2], tries: 1, usage: { tokens: 1, usd: 0.8 } }
  const show = (details?: ImprovementDetails, more: Partial<ShownProblem> = {}) => renderToStaticMarkup(<ImprovementSection problem={problem(more)} details={details} now={NOW} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

  it('is only there to ask for once it is a problem', () => {
    expect(show()).toContain('Suggest a change')
    expect(show(undefined, { isNone: { by: 'me', at } })).toBe('')
    expect(show(undefined, { tasks: [{ id: 1, title: 'x' }] })).toBe('')
  })

  it('shows the change, why, and what to be careful about', () => {
    const page = show({ improvement, isOutdated: true, change: { from: 'a', to: 'b', changes: [{ text: 'Build: other instructions' }], files: [{ name: 'stages/build.md', status: 'changed', added: 2, removed: 0, isTest: false }], texts: { 'stages/build.md': 'Test it.' }, changesFinder: ['delivery/review'] } })
    for (const part of ['Nobody told the builder.', 'for $0.80, from 2 tasks', 'told about 1 more', 'Build: other instructions', 'stages/build.md', 'When Delivery / review looks less closely', 'Your factory has changed since', 'Edit the text', 'Suggest something else']) expect(page).toContain(part)
  })

  it('says how it went otherwise', () => {
    const change = { from: 'a', to: 'b', changes: [{ text: 'Build: other instructions' }], files: [], texts: {} }
    expect(show({ improvement, change })).toMatch(/Take it over.*Turn it down/)
    expect(show({ improvement, change, isOutdated: true })).toContain('Kiln fitted the change into it')
    const misfit = show({ improvement, change, isOutdated: true, misfit: 'You both changed x.' })
    expect(misfit).toContain('You both changed x.')
    expect(misfit).not.toContain('Take it over')
    const decision = { what: 'taken' as const, by: 'me', at, before: 'a', after: 'bbbbbbbbbb' }
    const effect = { before: { had: 6, tasks: 8 }, after: { had: 0, tasks: 8 }, better: 'after' as const, isClear: true, ungrouped: 1 }
    const taken = { improvement: 7, problem: { id: 1, name: 'Empty lists' }, taken: decision, effect }
    const page = show({ improvement: { ...improvement, decision }, change, taken, undo: { from: 'b', to: 'a', files: [] } })
    expect(page).toContain('since version bbbbbbb of your factory')
    expect(page).toContain('It helps. The problem came up in 0 of 8 tasks with it, and in 6 of 8 tasks before. That is hardly chance.')
    expect(page).toContain('1 more task ended since')
    expect(page).toContain('Take it out again')
    expect(page).not.toMatch(/Turn it down|Edit|Test it/)
    expect(show({ improvement: { ...improvement, decision }, change, taken: { ...taken, taken: { ...decision, out: { by: 'me', at } } } })).not.toContain('Take it out again')
    expect(list(now({ taken: [taken] }))).toMatch(/What you changed against them.*Empty lists.*It helps/)
    expect(effectLabel({ ...taken, effect: { ...effect, isClear: false } })).toContain('That is less often, but it may be chance.')
    expect(effectLabel({ ...taken, effect: { ...effect, better: undefined, isClear: false } })).toContain('shows no difference')
    expect(effectLabel({ ...taken, effect: { ...effect, better: 'before' } })).toContain('more often since')
    expect(effectLabel({ ...taken, effect: { ...effect, after: { had: 0, tasks: 0 } } })).toBe('No task that started on it has ended yet.')
    expect(show({ improvement: { ...improvement, decision: { what: 'declined', by: 'me', at, reason: 'Too vague.' } }, change })).toMatch(/You turned it down.*Too vague/)
    expect(show({ improvement: { ...improvement, state: 'writing', refused: '- It may not change this: checks.' } })).toMatch(/An agent is writing.*didn&#x27;t take the last try/)
    expect(show({ improvement: { ...improvement, state: 'failed', refused: 'It changes nothing.' } })).toContain('It changes nothing.')
    const ticket = { repo: 'me/app', title: 'Fix the test', text: 'Now' }
    expect(show({ improvement: { ...improvement, state: 'repository', version: undefined, ticket } })).toContain('Make it a task')
    expect(show({ improvement: { ...improvement, state: 'repository', version: undefined, ticket: { ...ticket, task: 4 } } })).toContain('You made it a task: Fix the test')
  })
})
