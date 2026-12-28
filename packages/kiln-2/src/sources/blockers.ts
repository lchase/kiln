import { goesOn } from './markdown.js'

const HEADING = /^\s{0,3}#{1,6}\s/
const BLOCKED_BY = /^[\s>#*_-]*(?:is\s+)?blocked\s+by\b|^[\s>#*_-]*(?:needs|waits\s+for)\s+(?:the\s+)?releases?\s+of(?=[*_]*\s*(?::|$))/i
const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s/
const REFERENCE = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)|(?:\b([\w.-]+\/[\w.-]+))?#(\d+)\b/g

/**
 * The issues that an issue's text says it is blocked by, as `owner/repo#12`.
 * Reads a line like "Blocked by #12", a list below such a line, and a
 * "Blocked by" section, which is how skills that write tickets put it. What it
 * needs the release of has to be merged as well.
 */
export function blockersInText(text: string, repo: string): string[] {
  const found = new Set<string>()
  let within: 'section' | 'list' | undefined
  let before = ''
  for (const line of text.split(/\r?\n/)) {
    const isWrapped = goesOn(before)
    before = line
    if (BLOCKED_BY.test(line)) within = HEADING.test(line) ? 'section' : 'list'
    else if (HEADING.test(line)) within = undefined
    else if (within === 'list' && line.trim() !== '' && !LIST_ITEM.test(line) && !isWrapped) within = undefined
    if (!within) continue
    for (const [, urlRepo, urlNumber, otherRepo, number] of line.matchAll(REFERENCE)) {
      found.add(`${urlRepo ?? otherRepo ?? repo}#${urlNumber ?? number}`)
    }
  }
  return [...found]
}
