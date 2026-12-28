import { isRead, isTicketFolder, type AddedPlan, type FolderFile, type NewTicketPlan, type PlannedTicket, type TicketPlan } from '../plan.js'
import { keyLabel, type Task, type TaskStore } from '../store.js'
import { savePlan } from './save-plan.js'
import { FileRefusedError, findTasks, isNumberAlone, matches, namedInFile, namesBlockers, partsOf, readIssueFile, repoOf, titleOf } from './markdown.js'

export interface TicketFolder {
  /** Without the folders it is in. */
  name: string
  files: FolderFile[]
  path?: string
}

/**
 * Saves the tickets of a folder as one plan. Nothing starts. A plan that has
 * most of these tickets already is this one, and gets what the files say now.
 * With `id`, it is that one whatever the files say. A ticket that names no repository is for `repo`.
 */
export function addTicketFolder(repo: string, folder: TicketFolder, store: TaskStore, { id, repositories }: { id?: number; repositories?: string[] } = {}): AddedPlan {
  // Without secrets, as Kiln saves it. Otherwise it could never equal what is saved.
  const plan = store.cleanAll(readTicketFolder(repo, folder, store.list(), repositories))
  return savePlan({ ...plan, ...(folder.path ? { path: folder.path } : {}) }, findPlan(plan, store.plans(), id), store)
}

/** A ticket is only ever in one plan. Its key has the repository, the file's name and the title in it. */
function findPlan({ tickets }: NewTicketPlan, plans: TicketPlan[], id?: number): TicketPlan | undefined {
  const keys = new Set(tickets.map(({ key }) => key))
  const sharing = plans.map((plan) => ({ plan, shared: plan.tickets.filter(({ key }) => keys.has(key)) })).filter(({ shared }) => shared.length > 0)
  const [first, ...more] = sharing
  if (id !== undefined && sharing.every(({ plan }) => plan.id === id)) return plans.find((plan) => plan.id === id)
  if (!first) return undefined
  const { plan, shared } = first
  if (more.length === 0 && shared.length * 2 >= Math.min(keys.size, plan.tickets.length)) return plan
  const taken = sharing.map((other) => `${other.shared.map(({ file }) => file).join(', ')} in plan ${other.plan.id} (${other.plan.title})`)
  throw new FileRefusedError(`Some of these tickets already belong to another plan: ${taken.join('; ')}. Remove that plan, or rename the files`)
}

/** Reads the files together, so their order doesn't matter. `tasks` are all that Kiln has. */
export function readTicketFolder(repo: string, { name, files }: TicketFolder, tasks: Task[], repositories: string[] = [repo]): NewTicketPlan {
  const inReach = files.filter((file) => isRead(file.name)).sort((a, b) => fileName(a.name).localeCompare(fileName(b.name), 'en', { numeric: true }))
  const found = inReach.filter(isTicket).map((file) => {
    const { repo: own, refused } = repoOf(file.text, repo, repositories)
    return { ...readIssueFile(own, file), own, refused }
  })
  if (found.length === 0) throw new FileRefusedError(`${name} has no tickets. A ticket is a markdown file with a number in front of its name, such as 01-set-up.md, or with a "Blocked by" line`)
  const twice = found.find((ticket, at) => found.findIndex((other) => other.name.toLowerCase() === ticket.name.toLowerCase()) !== at)
  if (twice) throw new FileRefusedError(`${name} has two files named ${twice.name}`)

  const inFolder = found.map(({ dedupeKey, title, own }) => ({ source: 'markdown', dedupeKey, title, repo: own, state: 'queued' as const }))
  const keys = new Set(inFolder.map(({ dedupeKey }) => dedupeKey))
  const outside = tasks.filter((task) => !keys.has(task.dedupeKey))
  const issues = outside.filter(({ source }) => source === 'github')
  const finder = (own: string) => (words: string): { dedupeKey: string }[] => {
    for (const some of [findTasks(words, own, issues), matches(words, inFolder)]) if (some.length > 0) return some
    return isNumberAlone(words) ? [] : findTasks(words, own, outside)
  }

  const tickets = found.map(({ name: file, title, text, dedupeKey: key, own, refused }): PlannedTicket => {
    const find = finder(own)
    const blockedBy = new Set<string>()
    const needsRelease = new Set<string>()
    const unplaced: PlannedTicket['unplaced'] = []
    for (const { words, isRelease } of namedInFile(text)) {
      for (const { said, found: some } of placeEach(words, find)) {
        const [one, ...more] = some
        if (!one) unplaced.push({ words: said, why: 'Neither this folder nor Kiln has it' })
        else if (more.length > 0) unplaced.push({ words: said, why: `It can be ${some.map((other) => keyLabel(other.dedupeKey)).join(' or ')}` })
        else {
          blockedBy.add(one.dedupeKey)
          if (isRelease) needsRelease.add(one.dedupeKey)
        }
      }
    }
    return { key, file, title, text, ...(own === repo ? {} : { repo: own }), blockedBy: [...blockedBy], ...(needsRelease.size > 0 ? { needsRelease: [...needsRelease] } : {}), unplaced, ...(refused ? { refused } : {}) }
  })
  const others = inReach.filter((file) => !isTicket(file))
  return { repo, title: planTitle(name, others, tickets), tickets, leftOut: others.map((file) => file.name) }
}

/** What each part of the words means. A title can have a comma of its own, so the words are also tried as a whole. */
function placeEach<T>(words: string, find: (words: string) => T[]): { said: string; found: T[] }[] {
  const parts = partsOf(words).map((part) => ({ said: part.trim(), found: find(part) }))
  if (parts.length > 0 && parts.every(({ found }) => found.length > 0)) return parts
  const whole = find(words)
  return whole.length > 0 || parts.length === 0 ? [{ said: words, found: whole }] : parts
}

const SPEC = /^(?:spec|prd)\.\w+$/i
const isTicket = ({ name, text }: FolderFile) => /^\d/.test(fileName(name)) || (!SPEC.test(fileName(name)) && namesBlockers(text))
const fileName = (name: string) => name.split('/').at(-1) ?? name

/** From the spec beside the tickets, else from the folder's name. */
function planTitle(folder: string, others: FolderFile[], [first, ...more]: PlannedTicket[]): string {
  const spec = others.find(({ name }) => SPEC.test(fileName(name)))
  if (spec) return titleOf(folder, spec.text)
  if (/\w/.test(folder) && !isTicketFolder(folder)) return titleOf(folder, '')
  return more.length > 0 ? `${first!.title} and ${more.length} more` : first!.title
}
