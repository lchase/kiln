// What the server and the page both know about plans. Nothing here may need Node.js.

import type { Task } from './task.js'

/** One ticket of a plan. It becomes a task once the plan starts. */
export interface PlannedTicket {
  /** The key that its task will have. */
  key: string
  /** The name of its file. */
  file: string
  title: string
  text: string
  /** The keys of what has to be done before it, in this plan or outside it. */
  blockedBy: string[]
  /** What the ticket names as a blocker and Kiln can't place, in the ticket's own words, with the reason. */
  unplaced: { words: string; why: string }[]
}

/** A set of tickets that belong together, handed over at once. */
export interface NewTicketPlan {
  repo: string
  title: string
  tickets: PlannedTicket[]
  /** Files that aren't tickets, such as the spec. */
  leftOut: string[]
  /** Where the folder is on this computer, to read it again. The browser doesn't tell. */
  path?: string
  /** The keys of tickets that don't say what they wait for, where you said that it is nothing. */
  waitsForNothing?: string[]
}

export interface UnclearTicket extends Pick<PlannedTicket, 'key' | 'file' | 'title'> {
  why: string[]
  /** It has no word about blockers, so you can say that there are none. */
  saysNothing: boolean
}

/** What keeps the order of a plan from being clear. Nothing of it starts while there is any. */
export interface PlanOrder {
  unclear: UnclearTicket[]
  /** Tickets that wait for each other, as sentences. */
  loops: string[]
}

export const isClear = ({ unclear, loops }: PlanOrder): boolean => unclear.length === 0 && loops.length === 0

export interface TicketPlan extends NewTicketPlan {
  id: number
  createdAt: string
  updatedAt: string
}

export type TicketPlanSummary = Pick<TicketPlan, 'id' | 'repo' | 'title' | 'createdAt' | 'updatedAt'> & {
  tickets: number
  /** What it needs from you. */
  asks?: string
}

export interface TicketPlanDetails {
  plan: TicketPlan
  order: PlanOrder
  /** The tasks that Kiln has for tickets of the plan or for what they wait for, by key. */
  tasks: Record<string, Pick<Task, 'id' | 'title' | 'state'>>
}

export interface AddedPlan {
  plan: TicketPlan
  order: PlanOrder
  /** `changed` when Kiln had this plan and the files now say something else. */
  result: 'added' | 'changed' | 'already added'
}

export interface FolderFile {
  /** Its path in the folder, such as `issues/01-set-up.md`. */
  name: string
  text: string
}

/** The names of folders that say nothing about what the tickets in them are for. */
const TICKET_FOLDERS = ['issues', 'tickets']
export const isTicketFolder = (name: string): boolean => TICKET_FOLDERS.includes(name.toLowerCase())

/** Whether Kiln reads this file of a folder: markdown at its top, or in `issues` or `tickets`. */
export function isRead(name: string): boolean {
  const [file = '', ...folders] = name.split('/').reverse()
  return /\.(md|markdown)$/i.test(file) && !file.startsWith('.') && (folders.length === 0 || (folders.length === 1 && isTicketFolder(folders[0]!)))
}

/** What a plan without a clear order needs from you, in a few words. */
export function asksOf({ unclear, loops }: PlanOrder): string | undefined {
  if (unclear.length > 0) return unclear.length === 1 ? "1 ticket's order isn't clear" : `The order of ${unclear.length} tickets isn't clear`
  return loops.length > 0 ? 'Some tickets wait for each other' : undefined
}

/** For the Claude that writes your tickets. */
export function orderPrompt({ title, repo, path }: TicketPlan, { unclear, loops }: PlanOrder): string {
  const points = [...unclear.map(({ file, why }) => `- ${file}: ${why.join('. ')}.`), ...loops.map((loop) => `- ${loop}`)]
  return `The tickets for "${title}" in ${repo} don't make clear in which order they must be built${path ? `. They are in ${path}` : ''}:

${points.join('\n')}

For each of these tickets, work out which other tickets must be merged before it can start. Write that into its file as one line, such as "**Blocked by:** 01, 02" with the numbers of those files, or "**Blocked by:** None" if it can start at once. Tickets must not wait for each other. Change nothing else.`
}
