import { withoutVolatile } from '../run/same-failure.js'
import { isSame } from './pulls.js'

/** What a tool wrote about one finding. */
export interface Report {
  title: string
  text: string
  /** The tool. */
  reportedBy?: string
}

/** Sonar's names for its rules, with or without the language in front. */
const RULE = /(?<![\w:-])(?:[a-z][\w-]*:)?S\d{3,5}\b/g

/** The one Sonar rule that a text names. Undefined when there is none, or more than one. */
export function ruleIn(text: string): string | undefined {
  const rules = [...new Set(text.match(RULE) ?? [])]
  // A text often has both forms, such as `java:S1128` and the `S1128` of a link.
  const full = rules.filter((rule) => rule.includes(':'))
  const [rule, second] = rules.filter((one) => one.includes(':') || !full.some((other) => other.endsWith(`:${one}`)))
  return second === undefined ? rule : undefined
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
