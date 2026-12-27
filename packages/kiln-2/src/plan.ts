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
}

export interface TicketPlan extends NewTicketPlan {
  id: number
  createdAt: string
  updatedAt: string
}

export type TicketPlanSummary = Pick<TicketPlan, 'id' | 'repo' | 'title' | 'createdAt'> & { tickets: number }

export interface TicketPlanDetails {
  plan: TicketPlan
  /** The tasks that Kiln has for tickets of the plan or for what they wait for, by key. */
  tasks: Record<string, Pick<Task, 'id' | 'title' | 'state'>>
}

export interface AddedPlan {
  plan: TicketPlan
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
