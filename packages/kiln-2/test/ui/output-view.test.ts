import { describe, expect, it } from 'vitest'
import { inlineTokens, shapeOf } from '../../ui/lib/output-view.js'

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

describe('inlineTokens', () => {
  it('finds code, bold and italic', () => {
    expect(inlineTokens('Edit `a.ts` **now**, *then* test')).toEqual([
      { kind: 'text', text: 'Edit ' },
      { kind: 'code', text: 'a.ts' },
      { kind: 'text', text: ' ' },
      { kind: 'strong', text: 'now' },
      { kind: 'text', text: ', ' },
      { kind: 'em', text: 'then' },
      { kind: 'text', text: ' test' },
    ])
  })

  it('leaves HTML, scripts and links as plain text', () => {
    const text = '<script>alert(1)</script> <a href="javascript:x">[go](javascript:x)</a>'
    expect(inlineTokens(text)).toEqual([{ kind: 'text', text }])
    expect(inlineTokens('`<img onerror=x>`')).toEqual([{ kind: 'code', text: '<img onerror=x>' }])
  })

  it('leaves lone marks and line breaks alone', () => {
    expect(inlineTokens('2 * 3 = 6\n`open')).toEqual([{ kind: 'text', text: '2 * 3 = 6\n`open' }])
  })
})
