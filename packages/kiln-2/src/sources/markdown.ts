import { createHash } from 'node:crypto'
import path from 'node:path'
import type { TaskRunner } from '../run/runner.js'
import type { AddedFile, TaskStore } from '../store.js'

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
 * repository, never makes a second task. When its ticket wasn't ready, adding the
 * changed file has it checked again.
 */
export function addIssueFile(repo: string, file: IssueFile, { store, runner }: { store: TaskStore; runner: TaskRunner }): AddedFile {
  const name = path.basename(file.name.replaceAll('\\', '/')).trim()
  if (!/\.(md|markdown)$/i.test(name)) throw new FileRefusedError(`${name || 'It'} isn't a markdown file. Its name must end in .md`)
  if (file.text.includes('\0')) throw new FileRefusedError(`${name} isn't a text file`)
  const text = file.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (text === '') throw new FileRefusedError(`${name} is empty`)
  // Until Kiln can wait for blockers, it leaves the file where it is.
  const blockers = blockersInFile(text)
  if (blockers.length > 0) {
    throw new FileRefusedError(`${name} says it is blocked by ${blockers.join(', ')}, and Kiln can't wait for other work yet. If that is finished, take it out of the file and add the file again`)
  }

  const workflow = runner.factoryFor(repo).name
  const title = titleOf(name, text)
  const id = createHash('sha256').update(JSON.stringify([repo, name, title])).digest('hex').slice(0, 12)
  const { task, created } = store.add({ source: 'markdown', dedupeKey: `markdown:${name}#${id}`, repo, title, text, workflow })
  if (created) runner.wake()
  const result = created ? 'added' : runner.changeTicket(task.id, { title, text }) ? 'checked again' : 'already added'
  return { task: store.get(task.id) ?? task, result }
}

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
