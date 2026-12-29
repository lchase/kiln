import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { valuesAt, type Check, type Field } from '../factory/checks.js'
import type { WorkStage } from '../factory/types.js'
import type { HistoryEntry } from '../store.js'
import type { LineRange } from './diff.js'
import { HANDOVER } from './files.js'
import { lockedVersions, plainVersion } from './lock-files.js'

/** What Kiln found out itself about a stage's work. */
export interface Facts {
  /** The ticket's title and text. */
  ticket: string
  worktree: string
  /** The files that the visit changed, when a check needs them. */
  changed: () => Promise<string[]>
  /** The lines that a comment on the pull request can be about, by file. Undefined when the task isn't about one. */
  inChange?: () => Promise<Map<string, LineRange[]>>
  /** The numbers of the comments that you made on the pull request before. */
  earlier?: number[]
  handedOver: () => string[]
  /** Files to hand over that are in the wrong folder, by their path from the top of the worktree. */
  misplaced: () => Promise<string[]>
  /** For what earlier stages produced. */
  history: HistoryEntry[]
}

/** How many wrong things one message names. */
const MAX_NAMED = 10

/** The claims in a stage's answer that aren't true, in words for its agent. Throws when Kiln can't find out. */
export async function falseClaims(stage: WorkStage, output: Record<string, unknown>, facts: Facts): Promise<string[]> {
  const wrong: string[] = []
  for (const check of stage.checks) wrong.push(...(await lookInto(check, output, facts)))
  const rest = wrong.length - MAX_NAMED
  return rest > 0 ? [...wrong.slice(0, MAX_NAMED), `And ${rest} more.`] : wrong
}

async function lookInto(check: Check, output: Record<string, unknown>, { ticket, worktree, changed, inChange, earlier = [], handedOver, misplaced, history }: Facts): Promise<string[]> {
  const { field } = check
  const claimed = [...new Set(read(field, output).map(String))]
  switch (check.kind) {
    case 'every': {
      const from = history.findLast((entry) => entry.type === 'visit.finished' && check.source.output in entry.output)
      if (from?.type !== 'visit.finished') throw new Error(`its answer can't be checked, because no stage produced "${check.source.output}" yet`)
      const all = new Set(read(check.source, from.output).map(String))
      return [
        ...[...all].filter((value) => !claimed.includes(value)).map((value) => `${field.text} leaves out ${quote(value)} from ${check.source.text}.`),
        ...claimed.filter((value) => !all.has(value)).map((value) => `${field.text} has ${quote(value)}, which isn't in ${check.source.text}.`),
      ]
    }
    case 'changed': {
      const files = await changed()
      if (claimed.length === 0) return files.length === 0 ? [] : [`${field.text} is empty, but this stage changed ${files.slice(0, 3).join(', ')}${files.length > 3 ? ' and more' : ''}.`]
      return claimed.filter((name) => !files.includes(path.posix.normalize(name))).map((name) => `${field.text} has ${quote(name)}, but this stage didn't change that file.`)
    }
    case 'exists': {
      const places = valuesAt(output[field.output], field.path.slice(0, -1)) as Record<string, unknown>[]
      const problems = places.flatMap((place) => {
        const line = check.line === undefined ? undefined : (place[check.line] as number | undefined)
        return valuesAt(place, field.path.slice(-1)).flatMap((name) => whyMissing(worktree, String(name), line) ?? [])
      })
      return [...new Set(problems)].map((problem) => `${field.text}: ${problem}`)
    }
    case 'installed': {
      const locked = lockedVersions(worktree)
      if (!locked) return []
      const packages = valuesAt(output[field.output], field.path.slice(0, -1)) as Record<string, unknown>[]
      return packages.flatMap((each) => {
        const name = String(each[field.path.at(-1)!])
        const [is, says] = [locked(name), [...new Set(valuesAt(each, [check.versions]).map((version) => plainVersion(String(version))))].sort()]
        return is.join() === says.join() ? [] : [`${field.text}: the lock files have ${quote(name)} ${is.length === 0 ? 'in no version' : `in ${is.join(', ')}`}, and \`${check.versions}\` says ${says.length === 0 ? 'none' : says.join(', ')}.`]
      })
    }
    case 'inChange': {
      if (!inChange) return []
      const lines = await inChange()
      const places = valuesAt(output[field.output], field.path.slice(0, -1)) as Record<string, unknown>[]
      const wrong = places.flatMap((place) => {
        const [name, line] = [String(place[field.path.at(-1)!]).replace(/^\.\//, ''), Number(place[check.line])]
        const ranges = lines.get(name)
        if (!ranges) return [`the pull request doesn't change ${quote(name)}.`]
        if (ranges.length === 0) return [`${quote(name)} has no line to comment on, because it was deleted or isn't text. Put it beside another change.`]
        return ranges.some(([first, last]) => line >= first && line <= last) ? [] : [`line ${line} of ${quote(name)} isn't in the change. These are: ${ranges.slice(0, MAX_NAMED).map(([first, last]) => (first === last ? `${first}` : `${first} to ${last}`)).join(', ')}${ranges.length > MAX_NAMED ? ' and more' : ''}.`]
      })
      return [...new Set(wrong)].map((problem) => `${field.text}: ${problem}`)
    }
    case 'earlier':
      return [
        ...earlier.filter((id) => !claimed.includes(String(id))).map((id) => `${field.text} leaves out comment ${id}.`),
        ...[...new Set(claimed)].filter((id) => !earlier.includes(Number(id))).map((id) => `${field.text} has comment ${id}, which isn't one of the earlier comments.`),
        ...[...new Set(claimed.filter((id, index) => claimed.indexOf(id) !== index))].map((id) => `${field.text} has more than one entry for comment ${id}.`),
      ]
    case 'quoted': {
      const words = plainWords(ticket)
      return claimed
        .filter((quote) => plainWords(quote) === '' || !words.includes(plainWords(quote)))
        .map((text) => `${field.text} has ${quote(text)}, which isn't in the ticket. Quote the ticket's own words, and add nothing.`)
    }
    case 'handedOver': {
      const files = handedOver()
      const nameOf = (name: string) => path.posix.normalize(name).replace(`${HANDOVER}/`, '')
      const missing = claimed.filter((name) => !files.includes(nameOf(name)))
      if (missing.length === 0) return []
      const elsewhere = await misplaced()
      return missing.map((name) => {
        const found = elsewhere.find((file) => file === path.posix.normalize(name) || file.endsWith(`/${HANDOVER}/${nameOf(name)}`))
        return `${field.text} has ${quote(name)}, but there is no such file in ${HANDOVER}/.${found === undefined ? '' : ` It is at ${quote(found)}. Move it to ${HANDOVER}/ at the top of the worktree.`}`
      })
    }
  }
}

/** The words without their formatting, which an agent may leave out or lay out in its own way. */
const plainWords = (text: string) => text.normalize('NFKC').replace(/[*_`~]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase()

/** What keeps work on a ticket from starting, as the stage that checked it says. Empty when it is ready. */
export function missingIn({ ticket }: WorkStage, output: Record<string, unknown>): string[] {
  if (!ticket) return []
  const missing = read(ticket.missing, output).map(String).filter((text) => text.trim() !== '')
  if (missing.length > 0) return missing
  return read(ticket.criteria, output).length === 0 ? ['It has no acceptance criteria.'] : []
}

const read = ({ output, path }: Field, outputs: Record<string, unknown>) => valuesAt(outputs[output], path)
const quote = (text: string) => JSON.stringify(text.length > 200 ? `${text.slice(0, 200)}…` : text)

/** An agent wrote the name, and may have made links, so nothing outside the worktree is ever read. */
function whyMissing(worktree: string, name: string, line?: number): string | undefined {
  if (path.isAbsolute(name)) return `${quote(name)} must be a path from the top of the repository.`
  const root = realpathSync(worktree)
  let file: string
  try {
    file = realpathSync(path.join(root, name))
  } catch {
    return `there is no file ${quote(name)}.`
  }
  if (!file.startsWith(root + path.sep) || !statSync(file).isFile()) return `there is no file ${quote(name)}.`
  if (line === undefined) return undefined
  const text = readFileSync(file, 'utf8')
  const lines = text.split('\n').length - (text.endsWith('\n') || text === '' ? 1 : 0)
  return line >= 1 && line <= lines ? undefined : `${quote(name)} has no line ${line}. It has ${lines}.`
}

/** The files that conflicted in the last merge and still have git's markers. */
export function leftConflicts(worktree: string, history: HistoryEntry[]): string[] {
  const merged = history.findLast((entry) => entry.type === 'main.merged')
  const names = merged?.type === 'main.merged' ? (merged.conflicts ?? []) : []
  return names.flatMap((name) => {
    // One that is gone, or a link out of the worktree, has none.
    if (whyMissing(worktree, name) !== undefined) return []
    return /^(?:<{7}|>{7}) /m.test(readFileSync(path.join(worktree, name), 'utf8')) ? [`${quote(name)} still has conflict markers. Edit it so that both changes work together.`] : []
  })
}

/** What an agent is told about a check, so that it gets it right the first time. */
export function describeCheck(check: Check): string {
  const { text } = check.field
  switch (check.kind) {
    case 'every':
      return `\`${text}\` covers every \`${check.source.text}\`, each written exactly the same, and has no others.`
    case 'changed':
      return `\`${text}\` has only files that you changed, added or deleted in this stage, as paths from the top of this folder. It is empty only if you changed none.`
    case 'exists':
      return `\`${text}\` has only files that exist, as paths from the top of this folder${check.line === undefined ? '' : `, and \`${check.line}\` is a line in that file`}.`
    case 'installed':
      return `\`${check.versions}\` beside \`${text}\` has every version of that package in the lock files, written in full, and no others. It is empty when they don't have the package.`
    case 'inChange':
      return `\`${text}\` and \`${check.line}\` name a line that the diff of the pull request shows, with its number in the new version of the file. For something that was removed, take the closest line that is still there.`
    case 'earlier':
      return `\`${text}\` has the number of each comment that the person this work is for made on this pull request before, once, and no others. It is empty when none is shown above.`
    case 'quoted':
      return `\`${text}\` has only words copied from the ticket.`
    case 'handedOver':
      return `\`${text}\` has only names of files that you put in \`${HANDOVER}/\`.`
  }
}
