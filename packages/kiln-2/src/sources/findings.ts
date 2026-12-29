import { withoutVolatile } from '../run/same-failure.js'
import { isSame } from './pulls.js'

/** What a tool wrote about one finding. */
export interface Report {
  title: string
  text: string
  /** The tool. */
  reportedBy?: string
}

/** The public names of a vulnerability. */
const ADVISORY = /\b(?:CVE-\d{4}-\d{4,}|GHSA(?:-[2-9cfghjmpqrvwx]{4}){3})\b/gi

/**
 * Whether two reports are about the same finding: they say the same, apart from dates and the like, or they name the same
 * vulnerability. One tool that names it under two titles means two places, so those are two findings.
 */
export function isSameFinding(a: Report, b: Report): boolean {
  const hasSameTitle = isSame(withoutVolatile(a.title), withoutVolatile(b.title))
  if (hasSameTitle && isSame(withoutVolatile(a.text), withoutVolatile(b.text))) return true
  const named = advisoriesIn(a.title)
  return named !== '' && named === advisoriesIn(b.title) && (hasSameTitle || !isSame(a.reportedBy ?? '', b.reportedBy ?? ''))
}

const advisoriesIn = (title: string) => [...new Set((title.match(ADVISORY) ?? []).map((name) => name.toUpperCase()))].sort().join(' ')
