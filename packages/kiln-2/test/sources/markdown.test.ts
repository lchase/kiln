import { describe, expect, it } from 'vitest'
import { blockersInFile, namedInFile, titleOf } from '../../src/sources/markdown.js'

describe('titleOf', () => {
  it.each([
    ['---\ntitle: "Fix: export"\n---\n# Other', 'Fix: export'],
    ['---\nstatus: ready\n---\n\n# Fix export #\n', 'Fix export'],
    ['```\n# a comment\n```\n# Fix export', 'Fix export'],
    ['## What to build', 'Fix the export'],
  ])('reads %j', (text, title) => {
    expect(titleOf('01-fix-the_export.md', text)).toBe(title)
  })
})

describe('blockersInFile', () => {
  it.each([
    '# Fix export',
    '**Blocked by:** None (can start immediately)',
    'Blocked by: none - can start immediately',
    '## Blocked by\n\n- None\n\n## Acceptance criteria\n\n- [ ] It works',
    '## Blocked by\n\n## Next',
    '---\nblocked_by: []\n---\n# Fix export',
    '## Blocked by\n\n- [x] 01 Set up export',
    '```\nBlocked by: 01\n```',
    '**Blocked by:** None\n- [ ] It works',
  ])('finds none in %j', (text) => {
    expect(blockersInFile(text)).toEqual([])
  })

  it.each([
    ['**Blocked by:** 01, 02\n- [ ] It works', ['01, 02']],
    ['Blocked by #12', ['#12']],
    ['**Blocked by:**\n\n- 01 Set up export\n- `02`\n\nMore text', ['01 Set up export', '02']],
    ['## Blocked by\n\n01 Set up export.\n\n## Next\n\nText', ['01 Set up export']],
    ['---\nblocked_by:\n  - 01-setup\ntitle: x\n---\nText', ['01-setup']],
    ['---\nblockedBy: [1, 2]\n---', ['[1, 2]']],
    ['---\ndepends_on: 01-setup\n---', ['01-setup']],
  ])('finds them in %j', (text, blockers) => {
    expect(blockersInFile(text)).toEqual(blockers)
  })

  it.each([
    ['**Blocked by:** 02\n**Needs release of:** 01', [['02', false], ['01', true]]],
    ['## Needs the release of\n\n- 01\n- 02\n\nBlocked by: 03', [['01', true], ['02', true], ['03', false]]],
    ['## Blocked by\n\n- 02\n- Release of 01', [['02', false], ['01', true]]],
    ['Blocked by: 02, release of 01', [['02', false], ['01', true]]],
    ['Waits for the release of: 01, 02', [['01, 02', true]]],
    ['Needs release of: none', []],
    ['It needs release of the lock.\nNeeds release of the lock', []],
  ])('tells a release from a merge in %j', (text, named) => {
    expect(namedInFile(text).map(({ words, isRelease }) => [words, isRelease])).toEqual(named)
  })
})
