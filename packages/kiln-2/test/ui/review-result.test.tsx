import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ResultVerdict } from '@/components/review'
import type { Criterion, Finding, Review } from '../../src/review.js'

const criterion = (id: string, status: Criterion['status'], more: Partial<Criterion> = {}): Criterion => ({ id, text: `It does ${id}`, status, shows: `${id} is shown`, files: [], ...more })
const finding = (problem: string, isOpen = true): Finding => ({ key: problem, visit: 'review#1', isOpen, file: 'src/a.ts', line: 2, problem })
const review = (criteria: Criterion[], findings: Finding[] = []): Review => ({
  criteria, findings, proofVisit: 'proof#1', isReviewOld: false, unproven: criteria.filter(({ status }) => status !== 'proven'),
})
const html = (of: Review) => renderToStaticMarkup(<ResultVerdict taskId={1} review={of} />)

/** Each criterion's row, by its id. */
function rows(markup: string): Map<string, string> {
  return new Map(markup.split('<li id="criterion-').slice(1).map((row) => [row.slice(0, row.indexOf('"')), row]))
}

describe('the result', () => {
  it('says in one sentence that all is proven, with no list', () => {
    const page = html(review([criterion('C1', 'proven'), criterion('C2', 'proven')], [finding('Gone', false)]))
    expect(page).toContain('2 of 2 criteria proven, and nothing needs checking before merging.')
    expect(page).not.toContain('aria-label="To check"')
  })

  it('lists a failed and an unproven criterion at the top, and opens their rows', () => {
    const page = html(review([criterion('C1', 'proven', { how: 'test' }), criterion('C2', 'failed'), criterion('C3', 'unproven')], [finding('Wrong')]))
    const list = page.slice(page.indexOf('aria-label="To check"'), page.indexOf('</ul>', page.indexOf('aria-label="To check"')))
    expect(list).toContain('href="#criterion-C2"')
    expect(list).toContain('Not met: It does C2')
    expect(list).toContain('href="#criterion-C3"')
    expect(list).toContain('Not proven: It does C3')
    expect(list).toContain('src/a.ts:2')
    const found = rows(page)
    expect(found.get('C1')).toContain('data-state="closed"')
    expect(found.get('C1')).not.toContain('C1 is shown')
    expect(found.get('C1')).toContain('>test<')
    for (const id of ['C2', 'C3']) {
      expect(found.get(id)).toContain('data-state="open"')
      expect(found.get(id)).toContain(`${id} is shown`)
      expect(found.get(id)).toContain(`It does ${id}`)
    }
  })

  it('opens and closes a row with a button, which the keyboard reaches', () => {
    for (const row of rows(html(review([criterion('C1', 'proven'), criterion('C2', 'failed')]))).values()) {
      expect(row).toMatch(/<button type="button"(?: aria-controls="[^"]+")? aria-expanded="(true|false)"[^>]*focus-visible:ring/)
    }
  })

  it('points to a row whose criterion id has spaces or a #', () => {
    const page = html(review([criterion('AC #1', 'failed')]))
    const target = /href="#([^"]+)"/.exec(page)?.[1]
    expect(target).toMatch(/^[\w-]+$/)
    expect(page).toContain(`id="${target}"`)
  })

  it('shows the result of a task without criteria', () => {
    const page = html(review([], [finding('Wrong')]))
    expect(page).toContain('The ticket names no criteria to prove, and 1 thing needs checking before merging.')
    expect(rows(page).size).toBe(0)
  })
})
