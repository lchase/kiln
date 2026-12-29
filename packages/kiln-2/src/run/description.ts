import type { Group, WorkStage } from '../factory/types.js'
import { checkLabel, checksOf, isDecision, nameLabel, newTestsLabel, testChangesOf, type HistoryEntry, type Task, type TestLine } from '../task.js'
import { issuesOf } from '../grouped.js'
import { newest } from './prompt.js'
import type { PullRequestText } from './pull-request.js'

/** GitHub takes 65,536 characters. */
const BODY_LENGTH = 60_000
const OUTPUT_LENGTH = 12_000

/**
 * What the pull request says. The last stage's output is the summary, so a factory can have a stage that writes it.
 * What the other stages produced, such as test results and proof, can be opened below.
 */
export function describePullRequest(task: Task, workflow: Group, history: HistoryEntry[]): PullRequestText {
  // Why the work went which way is for you, in the task's history.
  const outputs = newest(history).flatMap((entry) => (entry.type === 'visit.finished' && !isDecision(entry.visit) ? [entry] : []))
  const inPublic = publishedIn(workflow, history)
  const summary = inPublic?.text ?? outputs.at(-1)?.output
  // First, so no text of an agent can swallow it.
  let body = [linkTo(task, history), summary && show(summary), describeChecks(history), describeTestChanges(history)].filter(Boolean).join('\n\n')
  for (const { visit, output } of inPublic ? [] : outputs.slice(0, -1)) {
    const section = `\n\n<details>\n<summary>${stageName(workflow, visit)}</summary>\n\n${show(output)}\n\n</details>`
    if (body.length + section.length > BODY_LENGTH) {
      body += '\n\nThe rest is too long to show here.'
      break
    }
    body += section
  }
  const files = history.flatMap((entry) => (entry.type === 'visit.finished' ? (entry.files ?? []) : []))
  if (files.length > 0 && !inPublic) body += `\n\nKiln has ${files.length === 1 ? '1 file' : `${files.length} files`} from this task, such as screenshots, on its task page.`
  return { title: inPublic?.title ?? task.title, body }
}

/** What a stage wrote for everyone. The rest stays with you then, because it could say how to attack what isn't fixed everywhere yet. */
function publishedIn(workflow: Group, history: HistoryEntry[]): { title: string; text: Record<string, unknown> } | undefined {
  for (const entry of history.toReversed()) {
    const name = entry.type === 'visit.finished' ? stageAt(workflow, entry.visit)?.publishes : undefined
    if (entry.type !== 'visit.finished' || name === undefined) continue
    const { title, text } = entry.output[name] as { title: string; text: string }
    return { title: title.replace(/\s+/g, ' ').trim(), text: { text } }
  }
  return undefined
}

function stageAt(workflow: Group, visit: string): WorkStage | undefined {
  let group: Group | undefined = workflow
  for (const part of visit.split('/')) {
    const stage: Group['stages'][number] | undefined = group?.stages.find(({ name }) => name === part.split('#')[0])
    if (stage?.kind === 'work') return stage
    group = stage?.kind === 'group' ? stage.group : undefined
  }
  return undefined
}

function describeChecks(history: HistoryEntry[]): string | undefined {
  const checks = checksOf(history)
  if (!checks) return undefined
  if (!checks.results) return '**Checks:** Kiln ran none on this change.'
  const list = `**Checks**, run by Kiln on a fresh copy:\n\n${checks.results.map((result) => bullet(`\`${result.command}\` ${checkLabel(result)}`)).join('\n')}`
  return checks.newTests ? `${list}\n\n**New tests:** ${newTestsLabel(checks.newTests)}` : list
}

/** How many lines the pull request names. Its diff has them all. */
const MAX_NAMED = 10

function describeTestChanges(history: HistoryEntry[]): string | undefined {
  const changes = testChangesOf(history)
  if (!changes) return undefined
  if (changes.problem) return "**Tests:** Kiln couldn't look for tests that were removed or skipped."
  const place = ({ file, line, text }: TestLine) => inCode(`${file}${line === undefined ? '' : `:${line}`}${text ? `  ${text}` : ''}`)
  const list = (title: string, items: string[]) =>
    items.length > 0 && bullet([`${title}:`, ...items.slice(0, MAX_NAMED).map((item) => bullet(item)), ...(items.length > MAX_NAMED ? ['- and more'] : [])].join('\n'))
  const lists = [
    list('Test lines that were removed or changed', changes.removed.map(place)),
    list('Tests that are skipped now', changes.skipped.map(place)),
    list('Changed files that decide what is checked', changes.checkFiles.map(inCode)),
  ]
  return `**Worth a look**, because this change touches how it is tested:\n\n${lists.filter(Boolean).join('\n')}`
}

/** Any text as code on one line, also with backticks in it. */
function inCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(({ length }) => length))
  const fence = '`'.repeat(longest + 1)
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}

/** GitHub shows the pull request on an issue that it closes. */
function linkTo(task: Task, history: HistoryEntry[]): string | undefined {
  const { source, url } = task
  // What isn't worth a change stays open. GitHub needs the word before each.
  if (source === 'github') return issuesOf(task, history).flatMap(({ name, decision }) => (decision?.worth === false ? [] : [`Closes ${name}`])).join('\n')
  return url && `Ticket: ${url}`
}

function show(output: Record<string, unknown>): string {
  return Object.entries(output)
    .map(([name, value]) => (typeof value === 'string' ? calm(shorten(value)) : `**${calm(nameLabel(name))}**\n\n${shorten(layOut(value))}`))
    .join('\n\n')
}

/** Any value as nested lists: what is in a list gets a bullet, and what has a name gets that in front. */
function layOut(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None'
    const long = longFields(value.filter(isRecord))
    return value.map((item) => bullet(isRecord(item) ? layOutItem(item, long) : layOut(item))).join('\n')
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) return 'None'
    return entries
      .map(([name, item]) => {
        const text = layOut(item)
        return bullet(`**${calm(nameLabel(name))}:**${isBlock(text) ? '\n\n' : ' '}${text}`)
      })
      .join('\n')
  }
  // Before it is indented, because `calm` finds a code block by its first column.
  return typeof value === 'string' ? calm(value) : String(value)
}

/** What fits beside other facts on one line. */
const FACT_LENGTH = 60

/** The text of a value that needs more than one line, such as a list. */
const isBlock = (text: string) => text.includes('\n') || text.startsWith('- ')

/** The fields that are too long for a shared line in at least one of the items, so that all items look the same. */
function longFields(items: Record<string, unknown>[]): Set<string> {
  const isLong = (value: unknown) => {
    const text = layOut(value)
    return isBlock(text) || text.length > FACT_LENGTH
  }
  return new Set(items.flatMap((item) => Object.keys(item).filter((name) => isLong(item[name]))))
}

/** One of several things, such as a finding. It has its bullet already, so its facts share lines and longer parts get their own. */
function layOutItem(item: Record<string, unknown>, long: Set<string>): string {
  const parts: string[] = []
  let facts: string[] = []
  const endLine = () => {
    if (facts.length > 0) parts.push(facts.join(' · '))
    facts = []
  }
  for (const [name, value] of Object.entries(item)) {
    const label = `**${calm(nameLabel(name))}:**`
    const text = layOut(value)
    if (!long.has(name)) {
      facts.push(`${label} ${text}`)
      continue
    }
    endLine()
    parts.push(isBlock(text) ? `${label}\n\n${text}` : `${label} ${text}`)
  }
  endLine()
  return parts.length > 0 ? parts.join('\n\n') : 'None'
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Further lines belong to the bullet only when they are indented as far as its text. */
const bullet = (text: string) => `- ${text.replace(/\n(?=[^\n])/g, '\n  ')}`

const shorten = (text: string) => (text.length > OUTPUT_LENGTH ? `${text.slice(0, OUTPUT_LENGTH)}\n\n(shortened)` : text)

const CODE = /(^```[^\n]*\n[\s\S]*?^```[ \t]*$|`[^`\n]+`)/m
/** Takes no space, and keeps GitHub from seeing what it would act on. */
const BREAK = '\u200B'

/**
 * An agent wrote this text, and Kiln posts it as you. So it must not notify people, or close and link other issues,
 * which GitHub does for `@name`, `#12` and an issue's address. In code, GitHub does neither.
 */
export function calm(text: string): string {
  return text
    .split(CODE)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(/@(?=\w)/g, `@${BREAK}`)
            .replace(/#(?=\d)/g, `#${BREAK}`)
            .replace(/\bGH-(?=\d)/gi, `GH${BREAK}-`)
            .replace(/\bgithub\.com(?=\/[^\s/]+\/[^\s/]+\/(?:issues|pull|discussions)\/\d)/gi, 'redirect.github.com'),
    )
    .join('')
}

/** What the page calls the stage of a visit such as `delivery#1/build#2`. */
function stageName(workflow: Group, visit: string): string {
  let group: Group | undefined = workflow
  let name = visit
  for (const part of visit.split('/')) {
    const id = part.split('#')[0]
    const stage: Group['stages'][number] | undefined = group?.stages.find((candidate) => candidate.name === id)
    name = stage?.displayName ?? nameLabel(id ?? visit)
    group = stage?.kind === 'group' ? stage.group : undefined
  }
  return name.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`)
}
