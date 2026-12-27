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
  const workflow = runner.factoryFor(repo).name
  const { name, title, text, dedupeKey } = readIssueFile(repo, file)
  const before = store.byKey(dedupeKey)
  // Once it has started, what the file says about others no longer counts.
  const blockers = before?.factoryVersion || (before && isFinal(before.state)) ? [] : findBlockers(name, text, dedupeKey, store.list().filter((other) => other.repo === repo && other.id !== before?.id), store)
  const { blockedBy = [], ...change } = lookAtBlockers(blockers, (key) => store.byKey(key))
  const { task, created } = store.add({ source: 'markdown', dedupeKey, repo, title, text, workflow, blockedBy })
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
function findBlockers(name: string, text: string, dedupeKey: string, others: Task[], store: TaskStore): Blocker[] {
  const found = new Map<string, Blocker>()
  for (const words of blockersInFile(text)) {
    const parts = partsOf(words).map((part) => matches(part, others))
    // A title can have a comma of its own.
    const tasks = parts.every((some) => some.length > 0) ? parts : [matches(words, others)]
    if (tasks.length === 0 || tasks.some((some) => some.length === 0)) {
      throw new FileRefusedError(`${name} says it is blocked by ${words}, and Kiln has no task for that in this repository. Add what comes first before it. If that is finished, take it out of the file`)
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

/** The names in a list such as `01, 02 and 03`. */
export const partsOf = (words: string): string[] => words.split(/[,;&]|\band\b/).filter((part) => /\w/.test(part))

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
      const names = [file, title, rest, number && `${number} ${title}`].filter((some): some is string => !!some)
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
  (text.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).join(' ').replace(/^(?:ticket|issue|task) (?=\d)/, '').replace(/^0+(?=\d)/, '')

const FRONT_MATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/

/** From the front matter, else the first main heading, else the file's name. */
export function titleOf(name: string, text: string): string {
  const front = FRONT_MATTER.exec(text)
  const named = /^title:[ \t]*(.+)$/m.exec(front?.[1] ?? '')?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2')
  const heading = withoutCode(text.slice(front?.[0].length ?? 0)).find((line) => /^#\s+\S/.test(line))
  const fromName = name.replace(/\.\w+$/, '').replace(/^\d+[-_. ]+/, '').replace(/[-_]+/g, ' ').trim()
  return named || heading?.replace(/^#\s+|\s+#*\s*$/g, '') || fromName.charAt(0).toUpperCase() + fromName.slice(1) || name
}

const LABEL = /^[\s>#*_-]*(?:(?:is\s+)?blocked[\s_-]*by\b|depends[\s_-]*on(?=[*_]*:))(.*)$/i
const HEADING = /^#{1,6}\s/
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/
const NONE = /^(?:(?:none|nothing|no|n\/a|null)(?![\w-])|~|\[\s*\]|$)/i

/** What the file says it is blocked by, in its own words: on the "Blocked by" line itself, in a list below it, or in a
 * section of that name. "None" and ticked items don't count. */
export function blockersInFile(text: string): string[] {
  const found: string[] = []
  let within: 'section' | 'list' | undefined
  for (const line of withoutCode(text)) {
    const label = LABEL.exec(line)
    if (label) {
      const rest = plain(label[1] ?? '')
      within = HEADING.test(line) ? 'section' : rest === '' ? 'list' : undefined
      if (!NONE.test(rest)) found.push(rest)
      continue
    }
    if (HEADING.test(line) || line === '---' || (within === 'list' && line.trim() !== '' && !LIST_ITEM.test(line))) within = undefined
    if (within && !/^\s*[-*+]\s+\[x\]/i.test(line) && !NONE.test(plain(line))) found.push(plain(line))
  }
  return found
}

/** Whether the file says anything about what comes before it, also when that is "None". */
export const namesBlockers = (text: string): boolean => withoutCode(text).some((line) => LABEL.test(line))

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
