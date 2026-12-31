import { describe, expect, it } from 'vitest'
import { fitInto } from '../../src/factory/fit.js'

const files = (all: Record<string, string>) => new Map(Object.entries(all).map(([name, text]) => [name, Buffer.from(text)]))
const texts = (all: Map<string, Buffer>) => Object.fromEntries([...all].map(([name, content]) => [name, content.toString()]))
const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\n'

describe('fitting a change into a factory that changed too', () => {
  it('keeps what both sides did', async () => {
    const base = files({ a: LINES, b: 'b', gone: 'x' })
    const changed = files({ a: LINES.replace('six', 'SIX'), b: 'b', new: 'n' })
    const yours = files({ a: LINES.replace('one', 'ONE'), b: 'mine', gone: 'x', own: 'o' })
    const { files: all, conflicts } = await fitInto(yours, base, changed)
    expect(conflicts).toEqual([])
    expect(texts(all)).toEqual({ a: LINES.replace('one', 'ONE').replace('six', 'SIX'), b: 'mine', new: 'n', own: 'o' })
  })

  it('names the files in which both changed the same place', async () => {
    const base = files({ a: LINES, gone: 'x' })
    const changed = files({ a: LINES.replace('two', '2'), gone: 'y' })
    expect((await fitInto(files({ a: LINES.replace('two', 'II') }), base, changed)).conflicts).toEqual(['a', 'gone'])
    // The same change on both sides is none.
    expect((await fitInto(changed, base, changed)).conflicts).toEqual([])
  })
})
