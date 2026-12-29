import { describe, expect, it } from 'vitest'
import { reviewOf, sourcesFor, type ReviewSources } from '../src/review.js'
import { riskOf } from '../src/risk.js'
import type { ChangedFile, HistoryEntry, StageSummary } from '../src/task.js'
import { glanceOf, noteWith, verdictOf } from '../ui/lib/review-view.js'

const SOURCES: ReviewSources = { criteria: 'ticket.criteria', proof: 'proof.entries', noProof: 'review.why', findings: ['review.findings'], reading: 'reading' }
const visits = (...all: [visit: string, output: object, commit?: string][]) =>
  all.map(([visit, output, commit], index) => ({ type: 'visit.finished', position: index + 1, visit, output, commit })) as unknown as HistoryEntry[]

const TICKET: [string, object] = ['check#1', { ticket: { criteria: [{ id: 'saves', text: 'It saves' }, { id: 'opens', text: 'It opens' }] } }]
const BUILD: [string, object, string] = ['build#1', { reading: { gaps: ['Which format'] } }, 'aaa']
const entry = (criterion: string, more: object = {}) => ({ criterion, shows: `${criterion} is shown`, ...more })
const proof = (...entries: object[]): [string, object] => ['proof#1', { proof: { entries } }]
const found = (problem: string, more: object = {}) => ({ file: 'src/a.ts', line: 2, problem, ...more })

describe('a review of finished work', () => {
  it('shows the proof of each criterion, or that there is none', () => {
    const review = reviewOf(visits(TICKET, BUILD, proof(entry('saves', { files: ['a.png'] }))), SOURCES)
    expect(review.criteria).toMatchObject([
      { id: 'saves', status: 'proven', shows: 'saves is shown', files: ['a.png'] },
      { id: 'opens', status: 'unproven', shows: 'The proof leaves it out.' },
    ])
    expect(review).toMatchObject({ proofVisit: 'proof#1', unproven: [{ id: 'opens' }], reading: { visit: 'build#1', value: { gaps: ['Which format'] } } })
    expect(reviewOf(visits(TICKET, BUILD), SOURCES).unproven).toHaveLength(2)
  })

  it('takes a status that the proof gives, and only `proven` as proof', () => {
    const { criteria } = reviewOf(visits(TICKET, BUILD, proof(entry('saves', { status: 'failed' }), entry('opens', { status: 'not_evidenced' }))), SOURCES)
    expect(criteria.map(({ status }) => status)).toEqual(['failed', 'unproven'])
  })

  it('takes how a criterion was shown and a caveat from the proof, and nothing else', () => {
    const { criteria } = reviewOf(visits(TICKET, BUILD, proof(entry('saves', { how: 'browser', caveat: 'Only in Chromium' }), entry('opens', { how: 3 }))), SOURCES)
    expect(criteria[0]).toMatchObject({ how: 'browser', caveat: 'Only in Chromium' })
    expect(criteria[1]).not.toHaveProperty('how')
    expect(criteria[1]).not.toHaveProperty('caveat')
  })

  it("doesn't count proof of older code", () => {
    const review = reviewOf(visits(TICKET, BUILD, proof(entry('saves'), entry('opens')), ['build#2', {}, 'bbb']), SOURCES)
    expect(review.unproven).toHaveLength(2)
    expect(review.criteria[0]!.shows).toContain('The code changed after')
  })

  it('needs no reason when a stage said why there is no proof, unless the code changed since', () => {
    const skipped = ['review#1', { review: { why: 'Nobody can notice it.', findings: [] } }] as [string, object]
    const review = reviewOf(visits(TICKET, BUILD, skipped), SOURCES)
    expect(review).toMatchObject({ unproven: [], criteria: [{ status: 'unproven', shows: 'Nobody can notice it.' }, {}] })
    expect(reviewOf(visits(TICKET, BUILD, skipped, ['build#2', {}, 'bbb']), SOURCES).unproven).toHaveLength(2)
    // With proof at hand, the reason to leave it out says nothing.
    expect(reviewOf(visits(TICKET, BUILD, skipped, proof(entry('saves'))), SOURCES).unproven).toMatchObject([{ id: 'opens' }])
  })

  it('tells open findings from those that the newest review no longer has', () => {
    const { findings, isReviewOld } = reviewOf(
      visits(BUILD, ['review#1', { review: { findings: [found('Old'), found('Still there')] } }], ['build#2', {}, 'bbb'], ['review#2', { review: { findings: [found('still  there', { severity: 'P2' })] } }]),
      SOURCES,
    )
    expect(findings).toMatchObject([{ isOpen: true, problem: 'still  there', visit: 'review#2' }, { isOpen: false, problem: 'Old', visit: 'review#1' }])
    expect(isReviewOld).toBe(false)
    expect(reviewOf(visits(['review#1', { review: { findings: [] } }], BUILD), SOURCES).isReviewOld).toBe(true)
  })

  it('belongs to the approval that names it', () => {
    const stage = (name: string, more: Partial<StageSummary>) => ({ name, approvals: [], ...more }) as unknown as StageSummary
    const stages = [stage('plan', { approvals: [{ name: 'ok', question: '?' }] }), stage('group', { stages: [stage('last', { approvals: [{ name: 'ship', question: '?', review: SOURCES }] })] })]
    expect(sourcesFor(stages, 'group#2/last#1/ship')).toBe(SOURCES)
    expect(sourcesFor(stages, 'plan#1/ok')).toBeUndefined()
    expect(sourcesFor(stages)).toBe(SOURCES)
  })
})

describe('the review in short', () => {
  it('has a line for each thing, and names what is unproven', () => {
    const review = reviewOf(visits(TICKET, BUILD, ['review#1', { review: { findings: [found('Wrong')] } }], proof(entry('saves'))), SOURCES)
    const changes = { files: [file('src/a.ts', 3, 1)], risk: { level: 'low' as const, reasons: ['Small'] } }
    expect(glanceOf(review, [], changes)).toMatchObject([
      { name: 'Criteria', text: '1 of 2 proven', tone: 'changes', details: ['Not proven: It opens'] },
      { name: 'Findings', text: '1 open' },
      { name: 'Size', text: '1 file, +3 −1' },
      { name: 'Risk', text: 'Low', details: ['Small'] },
    ])
  })

  it('adds the picked findings to the note', () => {
    const { findings } = reviewOf(visits(['review#1', { review: { findings: [found('Wrong'), found('Slow', { line: undefined })] } }]), SOURCES)
    expect(noteWith(' Nearly. ', findings)).toBe('Nearly.\n\nFix these findings:\n- src/a.ts:2: Wrong\n- src/a.ts: Slow')
    expect(noteWith('', findings.slice(0, 1))).toBe('Fix this finding:\n- src/a.ts:2: Wrong')
    expect(noteWith('Nearly.', [])).toBe('Nearly.')
  })
})

describe('the verdict', () => {
  it('says in one sentence that all is proven and nothing needs checking', () => {
    const review = reviewOf(visits(TICKET, BUILD, ['review#1', { review: { findings: [] } }], proof(entry('saves'), entry('opens'))), SOURCES)
    expect(verdictOf(review)).toEqual({ sentence: '2 of 2 criteria proven, and nothing needs checking before merging.', toCheck: [] })
  })

  it('lists what is not proven, caveats and open findings, each with where it is', () => {
    const review = reviewOf(
      visits(TICKET, ['review#1', { review: { findings: [found('Old')] } }], BUILD, ['review#2', { review: { findings: [found('Wrong')] } }], proof(entry('saves', { caveat: 'Only on Linux' }), entry('opens', { status: 'failed' }))),
      SOURCES,
    )
    expect(verdictOf(review)).toEqual({
      sentence: '1 of 2 criteria proven, and 3 things need checking before merging.',
      toCheck: [
        { text: 'Not met: It opens', place: 'opens', criterion: 'opens' },
        { text: 'Caveat: Only on Linux', place: 'saves', criterion: 'saves' },
        { text: 'Wrong', place: 'src/a.ts:2' },
      ],
    })
  })

  it('has a sentence without criteria too', () => {
    expect(verdictOf(reviewOf(visits(BUILD), {})).sentence).toBe('The ticket names no criteria to prove, and nothing needs checking before merging.')
    const found1 = reviewOf(visits(BUILD, ['review#1', { review: { findings: [found('Wrong')] } }]), SOURCES)
    expect(verdictOf(found1).sentence).toBe('The ticket names no criteria to prove, and 1 thing needs checking before merging.')
  })

  it('says when no proof was needed, without listing the criteria', () => {
    const review = reviewOf(visits(TICKET, BUILD, ['review#1', { review: { why: 'Nobody can notice it.', findings: [] } }]), SOURCES)
    expect(verdictOf(review)).toEqual({ sentence: 'No proof was needed, and nothing needs checking before merging.', toCheck: [] })
  })
})

const file = (name: string, added = 1, removed = 0, isTest = false): ChangedFile => ({ name, status: 'changed', added, removed, isTest })

describe('the risk label', () => {
  it.each([
    ['src/auth/index.ts', 'high'], ['src/userLogin.ts', 'high'], ['app/oauth-client.ts', 'high'], ['src/billing.py', 'high'], ['db/migrations/01.sql', 'high'], ['.env.example', 'high'],
    ['package.json', 'medium'], ['.github/workflows/ci.yml', 'medium'], ['Dockerfile', 'medium'],
    ['src/author.ts', 'low'], ['src/tokenizer.ts', 'low'], ['src/vite-env.d.ts', 'low'], ['package-lock.json', 'low'],
  ])('for %s is %s', (name, level) => {
    expect(riskOf([file(name)]).level).toBe(level)
  })

  it('counts the size without tests, lock files and documents', () => {
    expect(riskOf([file('src/a.ts', 150, 51)])).toMatchObject({ level: 'medium', reasons: ['It is large: 201 lines in 1 file, without tests and docs'] })
    expect(riskOf([file('src/a.ts', 801)]).level).toBe('high')
    expect(riskOf([file('src/a.test.ts', 5000, 0, true), file('package-lock.json', 5000), file('README.md', 5000), file('src/login.test.ts', 1, 0, true)]).level).toBe('low')
  })
})
