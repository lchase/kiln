import { describe, expect, it } from 'vitest'
import { fixPrompt, readVerdict, wrongVerdict, type UpdateTest } from '../src/update.js'

const lib = { name: 'lib', from: '1', to: '2', notes: 'the description', changes: 'x', use: 'y', needsAttention: false }
const wrong = (verdict: object, test?: UpdateTest) => wrongVerdict('verdict', readVerdict({ verdict: 'safe', why: 'x', packages: [lib], places: [], ...verdict }), test).join('\n')
const place = { file: 'a.ts', line: 3, change: 'Call it with an object.' }
const broken: UpdateTest = { commit: 'a', main: 'b', withUpdate: [{ command: 'npm test', exitCode: 1, output: '' }], without: [{ command: 'npm test', exitCode: 0, output: '' }] }

describe('a verdict on an update', () => {
  it('is refused when it contradicts itself or the checks', () => {
    expect(wrong({})).toBe('')
    expect(wrong({}, broken)).toContain('can\'t be "safe"')
    expect(wrong({ verdict: 'hold' }, broken)).toBe('')
    expect(wrong({ verdict: 'fine' })).toContain('must be one of: safe, fix, hold')
    expect(wrong({ packages: [] })).toContain('packages is empty')
    expect(wrong({ packages: [{ ...lib, needsAttention: true }] })).toContain('lib needs attention')
    expect(wrong({ verdict: 'fix', places: [place] })).toContain('no package needs attention')
    expect(wrong({ verdict: 'hold', places: [place] })).toContain('only for the verdict "fix"')
    expect(wrongVerdict('verdict', readVerdict(undefined), undefined)).not.toEqual([])
  })

  it('is refused when it says what missing release notes have', () => {
    expect(wrong({ packages: [{ ...lib, notes: ' ' }] })).toContain('release notes of lib')
    expect(wrong({ packages: [{ ...lib, notes: '', changes: '' }] })).toBe('')
  })

  it('that needs a fix comes with a prompt that has the places and the broken checks', () => {
    const verdict = { verdict: 'fix' as const, why: 'It takes an object now.', packages: [lib], places: [place] }
    const pull = { number: 7, author: 'dependabot[bot]', into: 'main', isUpdate: true as const }
    const text = fixPrompt({ repo: 'o/r', title: 'Bump lib', url: 'https://github.com/o/r/pull/7', pull }, verdict, broken)
    expect(text).toContain('Pull request #7 in o/r updates dependencies: Bump lib\nhttps://github.com/o/r/pull/7')
    expect(text).toContain('- a.ts:3: Call it with an object.')
    expect(text).toContain('- npm test')
  })
})
