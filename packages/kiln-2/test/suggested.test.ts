import { describe, expect, it } from 'vitest'
import { repeatedChecks, wrongSuggestions, type KnownSuggestion } from '../src/suggested.js'

const item = (id: string, more: object = {}) => ({ id, title: `About ${id}`, text: 'Do it.', ...more })
const run = (command: string, exitCode: number, output = '') => ({ command, exitCode, output })

describe('a list of suggestions', () => {
  it('has nothing twice, and nothing that is known', () => {
    const known: KnownSuggestion[] = [{ id: 'a.ts#old', title: 'Take out old', why: 'turned down' }, { id: 'b.ts', title: 'B', why: 'has a task' }]
    expect(wrongSuggestions('list', { any: true, items: [item('c.ts')] }, known)).toEqual([])
    expect(wrongSuggestions('list', { any: false, items: [item('A.ts#OLD'), item('b.ts'), item('c'), item('c'), item('d', { title: 'take out OLD' })] }, known)).toEqual([
      '`list.any` must be true, because `list.items` has something.',
      expect.stringContaining('"A.ts#OLD" was turned down before'), expect.stringContaining('"b.ts" has a task already'), '`list.items` has "c" more than once.', expect.stringContaining('"d" was turned down before, as "a.ts#old"'),
    ])
  })

  it('names a flaky test only with a check that ended differently and printed it', () => {
    const repeated = repeatedChecks([run('test', 0), run('lint', 1, 'always'), run('test', 1, 'FAIL export > works'), run('lint', 1, 'always')])
    expect(repeated).toEqual([{ command: 'test', passed: 1, failed: 1, failures: ['FAIL export > works'] }, { command: 'lint', passed: 0, failed: 2, failures: ['always'] }])
    const wrong = (check: string, test: string) => wrongSuggestions('list', { any: true, items: [item('x', { check, test })] }, [], repeated)
    expect(wrong('test', 'export > works')).toEqual([])
    expect(wrong('lint', 'always')).toEqual([expect.stringContaining("isn't one of the commands that ended differently")])
    expect(wrong('test', 'other')).toEqual([expect.stringContaining('No failed run of "test" printed "other"')])
    expect(wrong('test', '')).toHaveLength(1)
  })
})
