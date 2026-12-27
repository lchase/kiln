import { describe, expect, it } from 'vitest'
import { nameLabel } from '../../src/task.js'
import { hostOf, shapeOf } from '../../ui/lib/output-view.js'

describe('shapeOf', () => {
  it('shows a plan as a numbered list of strings', () => {
    const plan = { steps: ['Edit `a.ts`', 'Run tests'] }
    expect(shapeOf(plan)).toEqual({ kind: 'object', entries: [['steps', plan.steps]] })
    expect(shapeOf(plan.steps)).toEqual({ kind: 'strings', items: plan.steps })
  })

  it('keeps strings, numbers, booleans and null', () => {
    expect(shapeOf('a\nb')).toEqual({ kind: 'text', text: 'a\nb' })
    expect(shapeOf(3)).toEqual({ kind: 'scalar', text: '3' })
    expect(shapeOf(false)).toEqual({ kind: 'scalar', text: 'false' })
    expect(shapeOf(null)).toEqual({ kind: 'scalar', text: 'null' })
  })

  it('names empty lists and objects', () => {
    expect(shapeOf([])).toEqual({ kind: 'empty' })
    expect(shapeOf({})).toEqual({ kind: 'empty' })
  })

  it('puts objects with the same flat keys in rows', () => {
    const rows = [{ file: 'a.ts', lines: 3 }, { file: 'b.ts', lines: null }]
    expect(shapeOf(rows)).toEqual({ kind: 'rows', columns: ['file', 'lines'], rows })
  })

  it('puts objects with other keys, or nested values, in blocks', () => {
    const differ = [{ a: 1 }, { b: 2 }]
    expect(shapeOf(differ)).toEqual({ kind: 'blocks', items: differ })
    const nested = [{ a: { b: [1] } }, { a: { b: [] } }]
    expect(shapeOf(nested)).toEqual({ kind: 'blocks', items: nested })
  })

  it('keeps every item of a mixed list', () => {
    const mixed = ['a', 1, null, { b: true }, []]
    expect(shapeOf(mixed)).toEqual({ kind: 'list', items: mixed })
  })
})

it('turns names from a schema into words', () => {
  expect(['files_to_change', 'filesToChange', 'test-results', 'plan', 'openURLs', '_'].map(nameLabel)).toEqual([
    'Files to change', 'Files to change', 'Test results', 'Plan', 'OpenURLs', '_',
  ])
})

it('names the website of a link, and of nothing else', () => {
  expect(hostOf('https://github.com/me/app')).toBe('github.com')
  expect(hostOf('https://github.com@evil.example/me')).toBe('evil.example')
  expect(['javascript:alert(1)', '/etc/passwd', 'docs/a.md', '#top', 'https://', undefined].map(hostOf)).toEqual(Array(6).fill(undefined))
})
