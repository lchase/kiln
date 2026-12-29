import { createHash } from 'node:crypto'
import path from 'node:path'
import type { TaskRunner } from '../run/runner.js'
import { findLoop, loopLabel, lookAtBlockers } from '../run/blockers.js'
import { type AddedFile, isFinal, keyLabel, type Task, type TaskStore } from '../store.js'
import type { Blocker } from './source.js'

export interface IssueFile {
  /** Without its folder. */
  name: string
  text: string
}

/** Why a file can't become a task, in words for the person who added it. */
export class FileRefusedError extends Error {
  override name = 'FileRefusedError'
}

/**
 * Adds a task for a markdown file. The same file, by its name, title and
 * repository, never makes a second task. When its ticket wasn't ready, or it still
 * waits for other work, adding the changed file has it checked again.
 */
export function addIssueFile(repo: string, file: IssueFile, { store, runner }: { store: TaskStore; runner: TaskRunner }): AddedFile {
  const { repo: own, refused } = repoOf(file.text, repo, runner.factory().repositories)
  if (refused) throw new FileRefusedError(`${file.name}: ${refused}`)
  const workflow = runner.factoryFor(own).name
  const { name, title, text, dedupeKey } = readIssueFile(own, file)
  const before = store.byKey(dedupeKey)
  // Once it has started, what the file says about others no longer counts.
  const blockers = before?.factoryVersion || (before && isFinal(before.state)) ? [] : findBlockers(own, { name, title, text, dedupeKey }, store.list().filter((other) => other.id !== before?.id), store)
  const { blockedBy = [], ...change } = lookAtBlockers(blockers, (key) => store.byKey(key))
  const { task, created } = store.add({ source: 'markdown', dedupeKey, repo: own, title, text, workflow, blockedBy })
  if (created) {
    if (blockedBy.length > 0) store.record(task.id, change)
    runner.wake()
  }
  const isChanged = !created && (runner.changeBlockers(task.id, { title, text, blockers }) || runner.changeTicket(task.id, { title, text }))
  const result = created ? 'added' : isChanged ? 'checked again' : 'already added'
  return { task: store.get(task.id) ?? task, result }
}

interface ReadFile {
  name: string
  title: string
  text: string
  dedupeKey: string
}

/** What a file is as a ticket. */
export function readIssueFile(repo: string, file: IssueFile): ReadFile {
  const name = path.basename(file.name.replaceAll('\\', '/')).trim()
  if (!/\.(md|markdown)$/i.test(name)) throw new FileRefusedError(`${name || 'It'} isn't a markdown file. Its name must end in .md`)
  if (file.text.includes('\0')) throw new FileRefusedError(`${name} isn't a text file`)
  const text = file.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (text === '') throw new FileRefusedError(`${name} is empty`)

  const title = titleOf(name, text)
  const id = createHash('sha256').update(JSON.stringify([repo, name, title])).digest('hex').slice(0, 12)
  return { name, title, text, dedupeKey: `markdown:${name}#${id}` }
}

/** The tasks that the file is blocked by. Throws when Kiln has none for one of them, because nothing could tell it when that is done. */
function findBlockers(repo: string, { name, text, dedupeKey }: ReadFile, others: Task[], store: TaskStore): Blocker[] {
  const found = new Map<string, Blocker>()
  for (const words of blockersInFile(text)) {
    const tasks = placeEach(words, (some) => findTasks(some, repo, others)).map(({ found }) => found)
    if (tasks.length === 0 || tasks.some((some) => some.length === 0)) {
      throw new FileRefusedError(`${name} says it is blocked by ${words}, and Kiln has no task for that. Add what comes first before it. If that is finished, take it out of the file`)
    }
    for (const some of tasks) {
      const [task, ...more] = some
      if (more.length > 0) throw new FileRefusedError(`${name} says it is blocked by ${words}, which can be ${some.map((one) => `task ${one.id} (${one.title})`).join(' or ')}. Write the name of the file or the whole title`)
      found.set(task!.dedupeKey, { key: task!.dedupeKey, state: 'open' })
    }
  }
  const waiting = new Map(store.inState('blocked').map((task) => [task.dedupeKey, task.blockedBy]))
  const loop = findLoop(dedupeKey, waiting.set(dedupeKey, [...found.keys()]))
  if (loop) throw new FileRefusedError(loopLabel(loop))
  return [...found.values()]
}

/** A link, or a remark in brackets. One that goes on with "and" or a comma, such as `02 (and 03)`, names more. */
const IN_BRACKETS = /\[[^\]]*\]\([^)]*\)|\((?!\s*(?:and\b|[,;&]))(?:[^()]|\([^()]*\))*\)/g
/** A slash only between bare numbers, as in `01/03`. Otherwise it is part of a path. */
const SEPARATOR = /[,;&]|\s\+\s|(?<=(?:^|[\s,;&/])#?\d+)\/(?=#?\d+(?![\w.-]))|\band\b/g

/** Where each name in a list such as `01, 02 (search, filters) and 03` starts and ends. */
function placesOf(words: string): { from: number; to: number }[] {
  const masked = words.replace(IN_BRACKETS, (some) => '_'.repeat(some.length))
  const cuts = [...masked.matchAll(SEPARATOR)].map(({ index, 0: { length } }) => ({ from: index, to: index + length }))
  return [{ from: 0, to: 0 }, ...cuts].map(({ to }, at) => ({ from: to, to: cuts[at]?.from ?? words.length })).filter(({ from, to }) => /\w/.test(words.slice(from, to)))
}

/** The names in a list such as `01, 02 and 03`. */
export const partsOf = (words: string): string[] => placesOf(words).map(({ from, to }) => words.slice(from, to))

/** What each name in a list means. A title can have a comma or an "and" of its own, so names next to each other are also
 * tried as one. Nothing is left out: what can't be found is there with an empty `found`. */
export function placeEach<T>(words: string, find: (words: string) => T[]): { said: string; found: T[] }[] {
  const places = placesOf(words)
  if (places.length === 0) return [{ said: words, found: find(words) }]
  const placed: { said: string; found: T[] }[] = []
  for (let at = 0; at < places.length; ) {
    const said = (last: number) => words.slice(places[at]!.from, places[last]!.to).trim()
    let last = places.length - 1
    let found: T[] = []
    for (; last > at; last--) {
      // Of a link, a path or a remark, only a part would count, and the other names would be lost.
      const whole = said(last)
      const bare = whole.replaceAll(IN_BRACKETS, '').trim()
      found = whole.includes('](') || /[/(]/.test(bare) ? [] : find(bare)
      if (found.length > 0) break
    }
    if (last === at) found = find(said(at))
    placed.push({ said: said(last), found })
    at = last + 1
  }
  return placed
}

/** Every set of files has a 01 and every repository a #1, so a number alone only means something near. */
export const isNumberAlone = (words: string): boolean => /^\W*(?:ticket|issue|task)?s?\W*\d+\W*$/i.test(words)

/** What these words can mean for a ticket of this repository. Only a name also means something in another one. */
export function findTasks(words: string, repo: string, tasks: Task[]): Task[] {
  const near = matches(words, tasks.filter((task) => task.repo === repo))
  return near.length > 0 || isNumberAlone(words) ? near : matches(words, tasks.filter((task) => task.repo !== repo))
}

/** The tasks that these words can mean: a file by its name, number or title, or a GitHub issue as `#12`. */
export function matches<T extends Pick<Task, 'source' | 'dedupeKey' | 'title' | 'repo' | 'state'>>(words: string, tasks: T[]): T[] {
  const issue = /^(?:([\w.-]+\/[\w.-]+)?#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/)(\d+)$/.exec(words.trim())
  if (issue) {
    const [, short, long, number] = issue
    const named = tasks.filter((task) => task.dedupeKey.toLowerCase() === `github:${short ?? long ?? task.repo}#${number}`.toLowerCase())
    if (named.length > 0 || short || long) return named
  }
  // A link's address says it best. Otherwise, brackets at the end hold a remark.
  const said = simple((/\]\(([^)]+)\)/.exec(words)?.[1] ?? words.replace(/\s\(.*$/, '')).replace(/^.*\//, '').replace(/\.(md|markdown)\b/i, ''))
  const byRank = tasks
    .filter(({ source }) => source === 'markdown')
    .map((task) => {
      const file = simple(keyLabel(task.dedupeKey).replace(/\.\w+$/, ''))
      const [, number, rest] = /^(\d+) ?(.*)$/.exec(file) ?? []
      const title = simple(task.title)
      // Tickets often have their number in the title too, as in "01: Set up".
      const bare = number !== undefined && title.startsWith(`${number} `) ? title.slice(number.length + 1) : title
      const names = [file, title, bare, rest, number && `${number} ${bare}`].filter((some): some is string => !!some)
      const rank = names.includes(said) ? 2 : number !== undefined && said === number ? 1 : 0
      return { task, rank }
    })
  const best = Math.max(0, ...byRank.map(({ rank }) => rank))
  const found = best === 0 ? [] : byRank.filter(({ rank }) => rank === best).map(({ task }) => task)
  // Numbers start again with every set of files, and an older set is over by now.
  const unfinished = found.filter(({ state }) => !isFinal(state))
  return unfinished.length > 0 ? unfinished : found.slice(-1)
}

/** In lower case, with nothing but words and numbers, and without a word such as "ticket" or zeros in front. */
const simple = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).join(' ').replace(/^(?:ticket|issue|task)s? (?=\d)/, '').replace(/^0+(?=\d)/, '')

const FRONT_MATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/

/** From the front matter, else the first main heading, else the file's name. */
export function titleOf(name: string, text: string): string {
  const front = FRONT_MATTER.exec(text)
  const named = /^title:[ \t]*(.+)$/m.exec(front?.[1] ?? '')?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2')
  const heading = withoutCode(text.slice(front?.[0].length ?? 0)).find((line) => /^#\s+\S/.test(line))
  const fromName = name.replace(/\.\w+$/, '').replace(/^\d+[-_. ]+/, '').replace(/[-_]+/g, ' ').trim()
  return named || heading?.replace(/^#\s+|\s+#*\s*$/g, '') || fromName.charAt(0).toUpperCase() + fromName.slice(1) || name
}

const REPO = /^[\s>*_-]*repo(?:s|sitory|sitories)?[*_]*\s*:(.*)$/i
const REPO_HEADING = /^#{1,6}\s+repo(?:s|sitory|sitories)?[\s:*_#]*$/i

/** The repository that a ticket is for: the one that its text names on a "Repo:" line or under such a heading, else
 * `fallback`. `refused` says why it can't be built. */
export function repoOf(text: string, fallback: string, repositories: string[]): { repo: string; refused?: string } {
  const named: string[] = []
  let isWithin = false
  for (const line of withoutCode(text.replace(/\r\n?/g, '\n'))) {
    const words = REPO.exec(line)?.[1] ?? (isWithin && !HEADING.test(line) ? line : '')
    if (HEADING.test(line)) isWithin = REPO_HEADING.test(line)
    named.push(...partsOf(plain(words)))
  }
  const found = new Set<string>()
  for (const words of named) {
    const name = plain(words).replace(/[`*]/g, '').replace(/\s\(.*$/, '').replace(/^(?:https:\/\/)?github\.com\//i, '').replace(/(?:\.git)?\/?$/, '')
    const same = repositories.filter((repo) => [repo, repo.split('/')[1]].some((some) => some?.toLowerCase() === name.toLowerCase()))
    if (same.length > 1) return { repo: fallback, refused: `It names the repository ${name}, which can be ${same.join(' or ')}` }
    if (!same[0]) return { repo: fallback, refused: `It names the repository ${name}, which the factory doesn't list` }
    found.add(same[0])
  }
  const [repo = fallback, ...more] = found
  return more.length > 0 ? { repo: fallback, refused: `It names more than one repository: ${[...found].join(' and ')}. Split it into one ticket for each` } : { repo }
}

const LABEL = /^[\s>#*_-]*(?:(?:is\s+)?blocked[\s_-]*by\b|depends[\s_-]*on(?=[*_]*:))(.*)$/i
const HEADING = /^#{1,6}\s/
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/
const NONE = /^(?:(?:none|nothing|no|n\/a|null)(?![\w-])|~|\[\s*\]|$)/i

/** Such as "Needs release of: 01". The colon tells it from a sentence. */
const RELEASE_LABEL = /^[\s>#*_-]*(?:needs|waits\s+for)\s+(?:the\s+)?releases?\s+of(?=[*_]*\s*(?::|$))(.*)$/i
const RELEASE_OF = /^(?:the\s+)?releases?\s+of\s+/i

/** What the file says it is blocked by, in its own words. */
export const blockersInFile = (text: string): string[] => namedInFile(text).map(({ words }) => words)

/** What the file says comes first: on the "Blocked by" line itself, in a list below it, or in a section of that name.
 * "None" and ticked items don't count. With `isRelease`, it has to be released too. */
export function namedInFile(text: string): { words: string; isRelease: boolean }[] {
  const found: { words: string; isRelease: boolean }[] = []
  let within: 'section' | 'list' | undefined
  let needsRelease = false
  const add = (words: string) => {
    if (NONE.test(words)) return
    const parts = partsOf(words).map((part) => part.trim())
    const at = needsRelease ? 0 : parts.findIndex((part) => RELEASE_OF.test(part))
    // "02, release of 01" names one of each kind. From the first release on, all of them are.
    if (at > 0) found.push(...parts.map((part, place) => ({ words: part.replace(RELEASE_OF, ''), isRelease: place >= at })))
    else found.push({ words: at === 0 ? words.replace(RELEASE_OF, '') : words, isRelease: at === 0 })
  }
  for (const line of unwrapped(withoutCode(text))) {
    const release = RELEASE_LABEL.exec(line)
    const label = release ?? LABEL.exec(line)
    if (label) {
      const rest = plain(label[1] ?? '')
      within = HEADING.test(line) ? 'section' : rest === '' ? 'list' : undefined
      needsRelease = release !== null
      add(rest)
      continue
    }
    if (HEADING.test(line) || line === '---' || (within === 'list' && line.trim() !== '' && !LIST_ITEM.test(line))) within = undefined
    if (within && !/^\s*[-*+]\s+\[x\]/i.test(line)) add(plain(line))
  }
  return found
}

/** Puts a "Blocked by" line that goes on after a comma or an "and" back into one. */
function unwrapped(lines: string[]): string[] {
  const whole: string[] = []
  for (const line of lines) {
    const before = whole.at(-1)
    if (before !== undefined && /\S/.test(line) && !HEADING.test(line) && !LIST_ITEM.test(line) && (LABEL.test(before) || RELEASE_LABEL.test(before)) && goesOn(before)) whole[whole.length - 1] = `${before.trimEnd()} ${line.trim()}`
    else whole.push(line)
  }
  return whole
}

/** Whether a list of names goes on in the next line. */
export const goesOn = (line: string): boolean => /(?:[,;&+]|\band)\s*$/i.test(line)

/** Whether the file says anything about what comes before it, also when that is "None". */
export const namesBlockers = (text: string): boolean => withoutCode(text).some((line) => LABEL.test(line)) || namedInFile(text).length > 0

/** Without list marks, bold marks and the colon after a label. */
const plain = (text: string) =>
  text
    .replace(/<!--.*?-->/g, '')
    .replace(LIST_ITEM, '')
    .replace(/^\s*\[ \]\s/, '')
    .replace(/^[\s>:*_`(-]+|[\s*_`.]+$/g, '')

/** The lines that aren't in a code block, where a heading or a label is only an example. */
function withoutCode(text: string): string[] {
  let fence: string | undefined
  return text.split('\n').filter((line) => {
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1]
    if (fence !== undefined) {
      if (mark?.startsWith(fence)) fence = undefined
      return false
    }
    fence = mark
    return mark === undefined
  })
}
