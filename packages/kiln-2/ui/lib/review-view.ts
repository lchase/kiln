// What a review comes down to, in words. No React in here, so tests can call it directly.
import { checkLabel, checksOf, testChangesOf, type HistoryEntry, type NewTests, type TaskChanges } from '../../src/task.js'
import type { Finding, Review } from '../../src/review.js'
import type { Tone } from './task-view.js'

export interface Glance {
  name: string
  text: string
  tone: Tone
  details?: string[]
}

const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`

export const findingPlace = ({ file, line }: Finding) => `${file}${line === undefined ? '' : `:${line}`}`

export const criteriaLabel = ({ criteria }: Review) => `${criteria.filter(({ status }) => status === 'proven').length} of ${criteria.length} proven`

export function findingsLabel({ findings }: Review): string {
  const open = findings.filter(({ isOpen }) => isOpen).length
  const gone = findings.length - open
  return `${open} open${gone > 0 ? `, ${gone} not found again` : ''}`
}

/** Something to look at before merging, and the criterion or the file it is about. */
export interface ToCheck {
  text: string
  place: string
  /** The id of the criterion, whose row it points to. */
  criterion?: string
}

/** The result in one sentence, and what needs checking before merging. */
export function verdictOf(review: Review): { sentence: string; toCheck: ToCheck[] } {
  const { criteria, unproven, findings } = review
  const proven = criteria.filter(({ status }) => status === 'proven')
  // The same reason stands with every criterion when a rule left the proof out.
  const skipped = criteria.length > proven.length && unproven.length === 0
  const toCheck: ToCheck[] = [
    ...unproven.map(({ id, status, text }) => ({ text: `${status === 'failed' ? 'Not met' : 'Not proven'}: ${text}`, place: id, criterion: id })),
    ...proven.flatMap(({ id, caveat }) => (caveat === undefined ? [] : [{ text: `Caveat: ${caveat}`, place: id, criterion: id }])),
    ...findings.filter(({ isOpen }) => isOpen).map((finding) => ({ text: finding.problem, place: findingPlace(finding) })),
  ]
  const shown = criteria.length === 0 ? 'The ticket names no criteria to prove' : skipped ? 'No proof was needed' : `${proven.length} of ${count(criteria.length, 'criterion', 'criteria')} proven`
  const left = toCheck.length === 0 ? 'nothing needs' : `${count(toCheck.length, 'thing')} ${toCheck.length === 1 ? 'needs' : 'need'}`
  return { sentence: `${shown}, and ${left} checking before merging.`, toCheck }
}

const NEW_TESTS: Record<NewTests['result'], { text: string; tone: Tone }> = {
  proven: { text: 'fail without this change, as they should', tone: 'pass' },
  unproven: { text: 'also pass without this change', tone: 'changes' },
  none: { text: 'none', tone: 'changes' },
  only_tests: { text: 'only tests changed', tone: 'outline' },
  unknown: { text: 'not tried without this change', tone: 'changes' },
}

/** One line for each thing to judge by, with what needs a look standing out. */
export function glanceOf(review: Review, history: HistoryEntry[], changes?: TaskChanges): Glance[] {
  const lines: Glance[] = []
  const { criteria, unproven, findings, isReviewOld } = review
  if (criteria.length > 0) {
    const isAllProven = criteria.every(({ status }) => status === 'proven')
    // The same reason stands with every criterion when a rule left the proof out.
    const skipped = !isAllProven && unproven.length === 0
    lines.push({
      name: 'Criteria',
      text: skipped ? 'No proof needed' : criteriaLabel(review),
      tone: skipped ? 'outline' : isAllProven ? 'pass' : criteria.some(({ status }) => status === 'failed') ? 'destructive' : 'changes',
      details: skipped ? [criteria[0]!.shows] : unproven.map(({ status, text }) => `${status === 'failed' ? 'Not met' : 'Not proven'}: ${text}`),
    })
  }
  if (findings.length > 0 || isReviewOld) {
    const isOpen = findings.some((finding) => finding.isOpen)
    lines.push({ name: 'Findings', text: findingsLabel(review), tone: isOpen || isReviewOld ? 'changes' : 'pass', details: isReviewOld ? ['The code changed after the newest review'] : undefined })
  }
  const checks = checksOf(history)
  if (checks) {
    const failed = checks.results?.filter(({ exitCode }) => exitCode !== 0) ?? []
    lines.push({
      name: 'Checks',
      text: !checks.results ? 'None ran' : failed.length === 0 ? `${count(checks.results.length, 'check')} passed` : `${failed.length} failed`,
      tone: !checks.results ? 'changes' : failed.length === 0 ? 'pass' : 'destructive',
      details: failed.map((result) => `${result.command} ${checkLabel(result)}`),
    })
    if (checks.newTests) lines.push({ name: 'New tests', ...NEW_TESTS[checks.newTests.result] })
  }
  const touched = testChangesOf(history)
  if (touched) {
    const { removed, skipped, checkFiles, problem } = touched
    const parts = [
      removed.length > 0 && `${count(removed.length, 'test line')} removed or changed`,
      skipped.length > 0 && `${count(skipped.length, 'test')} skipped`,
      checkFiles.length > 0 && `changed: ${checkFiles.join(', ')}`,
    ].filter((part) => part !== false)
    lines.push({ name: 'How it is tested', text: problem ? 'Not looked at' : 'Was changed too', tone: 'changes', details: problem ? [problem] : parts })
  }
  if (changes) {
    const { files, risk } = changes
    const sum = (key: 'added' | 'removed') => files.reduce((total, file) => total + file[key], 0)
    lines.push({ name: 'Size', text: `${count(files.length, 'file')}, +${sum('added')} −${sum('removed')}`, tone: 'outline' })
    lines.push({ name: 'Risk', text: { low: 'Low', medium: 'Medium', high: 'High' }[risk.level], tone: ({ low: 'pass', medium: 'changes', high: 'destructive' } as const)[risk.level], details: risk.reasons })
  }
  return lines
}

/** Your note, with the findings that you want fixed. */
export function noteWith(note: string, findings: Finding[]): string {
  if (findings.length === 0) return note
  const list = findings.map((finding) => `- ${findingPlace(finding)}: ${finding.problem}`).join('\n')
  return [note.trim(), `Fix ${findings.length === 1 ? 'this finding' : 'these findings'}:\n${list}`].filter(Boolean).join('\n\n')
}
