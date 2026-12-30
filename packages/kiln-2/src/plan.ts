// What the server and the page both know about plans. Nothing here may need Node.js.

import type { Progress, Task, TaskSummary, Usage } from './task.js'

/** Why you can't do this with a plan now, in words for you. */
export class PlanRefusedError extends Error {
  override name = 'PlanRefusedError'
}

/** One ticket of a plan. It becomes a task once the plan starts. */
export interface PlannedTicket {
  /** The key that its task will have. */
  key: string
  /** The name of its file, or its issue such as `#12`. */
  file: string
  title: string
  text: string
  /** The keys of what has to be done before it, in this plan or outside it. */
  blockedBy: string[]
  /** Those of `blockedBy` whose release it needs. That they are merged isn't enough. */
  needsRelease?: string[]
  /** What the ticket names as a blocker and Kiln can't place, in the ticket's own words, with the reason. */
  unplaced: { words: string; why: string }[]
  /** Where you can look at it. */
  url?: string
  /** Only when it isn't the plan's. */
  repo?: string
  /** The blockers that its source keeps as links, next to those in the text. */
  linked?: string[]
  /** Why Kiln must not build it. The plan can't start with it. */
  refused?: string
  /** Its file is gone, but work on it had begun and goes on. */
  dropped?: true
}

/** A set of tickets that belong together, handed over at once. */
export interface NewTicketPlan {
  repo: string
  title: string
  tickets: PlannedTicket[]
  /** Where it was handed over, when Kiln follows it there by itself. `isGone` when it was closed or taken back since. */
  source?: { name: string; /** The kind of work that it is. */ automation?: string; key: string; url?: string; isGone?: boolean }
  /** What the source shows for the plan as a whole. */
  shown?: Progress
  /** Files that aren't tickets, such as the spec, or sub-issues that are closed. */
  leftOut: string[]
  /** Where the folder is on this computer, to read it again. The browser doesn't tell. */
  path?: string
  /** The keys of tickets that don't say what they wait for, where you said that it is nothing. */
  waitsForNothing?: string[]
  /** Who let it start, and when. From then on its tickets are tasks. */
  approved?: { by: string; at: string; /** Nobody looked at it before. */ byItself?: true }
  /** Whether it starts without you, or why it asks. Missing when plans of its source always ask. `byYou` when you wanted to look first, which stays so when its tickets change. */
  start?: 'alone' | { asks: string; byYou?: true }
  /** You know that it started by itself. */
  isStartSeen?: true
  /** You put it aside, so it isn't in the Inbox. */
  later?: boolean
  /** No agent starts for it. By you, or because it used up its spending limit. */
  paused?: { at: string } & ({ why: 'you'; by: string } | { why: 'limit' })
  /** You stopped it for good. */
  ended?: { by: string; at: string }
  /** In dollars. Once its tasks have cost this much, the plan is paused. */
  spendLimit?: number
  /** What the files say now, when that is something else and you haven't answered yet. Only once the plan was approved. */
  next?: NextTickets
  /** The keys of blockers that came to nothing, where you said to go on without them. */
  waived?: string[]
  /** The releases that you said are out, by the key of the ticket that they are of. */
  releases?: Record<string, Release>
  /** The keys of blockers that are done and that Kiln has no task for, while a ticket still needs their release. */
  doneOutside?: string[]
  /** What was done with the plan as a whole, the oldest first. */
  log?: PlanLogEntry[]
  /** What an agent said about each ticket, by key, once you asked for that. */
  checks?: Record<string, TicketCheck>
}

export interface Release {
  by: string
  at: string
  /** Its version, or whatever else you noted for the agents. */
  version?: string
}

/** Something that is merged, and that tickets need the release of. */
export interface AwaitedRelease {
  key: string
  title: string
  /** The keys of the tickets that wait for it. */
  behind: string[]
}

/** `at` is when Kiln read it, and tells one change from the next. */
export interface NextTickets extends Pick<NewTicketPlan, 'title' | 'tickets' | 'leftOut' | 'waitsForNothing'> {
  at: string
}

/** Every repository that its tickets are for. */
export const reposOf = ({ repo, tickets }: NewTicketPlan): string[] => [...new Set(tickets.map((ticket) => ticket.repo ?? repo))]

/** What one of its tickets is. */
export const ticketWord = ({ source }: NewTicketPlan): 'issue' | 'file' => (source ? 'issue' : 'file')

/** The plan as it would be with these tickets. */
export const asPlan = (plan: TicketPlan, { title, tickets, leftOut, waitsForNothing }: Pick<NewTicketPlan, 'title' | 'tickets' | 'leftOut' | 'waitsForNothing'>): TicketPlan => ({ ...plan, title, tickets, leftOut, waitsForNothing })

export interface PlanChanges {
  added: PlannedTicket[]
  /** With what they say now. `isChecked` when its task waits for a better ticket, so it takes this one. */
  changed: { ticket: PlannedTicket; hasNewOrder: boolean; hasStarted: boolean; isChecked?: true }[]
  dropped: { ticket: PlannedTicket; hasStarted: boolean }[]
  /** What keeps you from taking the changes over. */
  order: PlanOrder
}

/** A task that was rejected or cancelled, although tickets still wait for it. */
export interface LostBlocker {
  key: string
  task: Pick<Task, 'id' | 'title' | 'state' | 'reason'>
  /** The keys of the tickets that wait for it, without and with those that wait for these. */
  direct: string[]
  behind: string[]
}

/** `what` goes on from "The plan", such as "was ended". */
export interface PlanLogEntry {
  at: string
  by?: string
  what: string
}

export interface PlanEvent {
  at: string
  text: string
  by?: string
  task?: Pick<Task, 'id' | 'title'>
}

/** Whether work on a ticket could start, as the workflow's own stage for that says. */
export type TicketCheck =
  | { state: 'waiting' }
  /** `corrects` is an answer that wasn't true, which it is to correct. */
  | { state: 'running'; runId: string; corrects?: { reason: string; output: Record<string, unknown>; tries: number }; usage?: Usage }
  /** Ready when nothing is missing. */
  | { state: 'done'; missing: string[]; usage: Usage; at: string }
  | { state: 'failed'; reason: string; usage?: Usage }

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
  isApproved: boolean
  isPaused: boolean
  isEnded: boolean
  /** It starts by itself soon, unless its tickets change. */
  startsAlone?: boolean
  /** It started by itself, and you haven't said yet that you know. With when. */
  startedAlone?: string
  /** Its tasks, once you approved it. */
  taskIds: number[]
  /** What it needs from you. */
  asks?: string
}

export interface TicketPlanDetails {
  plan: TicketPlan
  order: PlanOrder
  /** The tasks that Kiln has for tickets of the plan or for what they wait for, by key. */
  tasks: PlanTasks
  /** What each ticket's own text says about blockers, by key. Empty for "None". */
  said: Record<string, string[]>
  /** The most tasks that run at the same time, over all plans. */
  atOnce?: number
  /** What its tasks and the check of its tickets have cost so far. */
  usage: Usage
  changes?: PlanChanges
  lost: LostBlocker[]
  releases: AwaitedRelease[]
  /** Once it was approved, the newest first. */
  events: PlanEvent[]
  /** The factory has a stage that can check the tickets before the plan starts. */
  canCheck: boolean
}

/** With `turn`, someone has to act on its pull request. */
export type PlanTasks = Record<string, Pick<Task, 'id' | 'title' | 'state'> & Partial<Pick<TaskSummary, 'reason' | 'pullRequest' | 'turn'>>>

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

/** What a plan needs from you, in a few words. */
export function asksOf(plan: NewTicketPlan, order: PlanOrder, { lost = [], releases = [] }: Partial<Pick<TicketPlanDetails, 'lost' | 'releases'>> = {}): string | undefined {
  if (plan.approved) {
    if (plan.ended) return undefined
    if (plan.paused?.why === 'limit') return LIMIT_REACHED
    if (lost[0]) return lostLabel(lost[0])
    // A release can take days, so it comes after what you can answer at once.
    return plan.next ? CHANGED : releases.length > 0 ? releaseLabel(releases) : undefined
  }
  return whyNotClear(order) ?? (plan.later || plan.start === 'alone' ? undefined : (whyNotReady(plan) ?? START_QUESTION))
}

/** The tickets that lack something, as far as they were checked. */
export const unreadyIn = ({ tickets, checks = {} }: NewTicketPlan): { ticket: PlannedTicket; missing: string[] }[] =>
  tickets.flatMap((ticket) => {
    const check = checks[ticket.key]
    return check?.state === 'done' && check.missing.length > 0 ? [{ ticket, missing: check.missing }] : []
  })

export function whyNotReady(plan: NewTicketPlan): string | undefined {
  const { length } = unreadyIn(plan)
  return length === 0 ? undefined : length === 1 ? "1 ticket isn't ready" : `${length} tickets aren't ready`
}

/** The tickets that an agent can still be asked about. One that is a task already is checked there. */
export const uncheckedIn = ({ tickets, checks = {} }: NewTicketPlan, tasks: PlanTasks): PlannedTicket[] =>
  tickets.filter(({ key, refused }) => !refused && !tasks[key] && (checks[key] === undefined || checks[key].state === 'failed'))

/** For the Claude that writes your tickets. */
export function readyPrompt(plan: TicketPlan): string {
  const points = unreadyIn(plan).map(({ ticket, missing }) => `- ${ticket.file}: ${missing.join(' ')}`)
  return `These tickets for "${plan.title}" in ${plan.repo} lack something, so work on them can't start${plan.path ? `. They are in ${plan.path}` : ''}:

${points.join('\n')}

Add what is missing to each ${ticketWord(plan)}. Ask me about anything that you can't know. Don't change the ${plan.source ? 'titles of the issues' : 'names or titles of the files'}, or what they are blocked by.`
}
export const LIMIT_REACHED = 'This plan reached its spending limit'
export const CHANGED = 'The tickets of this plan have changed'
export const lostLabel = ({ task, behind }: LostBlocker) => `"${task.title}" was ${task.state}, and ${behind.length === 1 ? '1 ticket waits' : `${behind.length} tickets wait`} for it`
export const releaseLabel = ([first, ...more]: AwaitedRelease[]) => (more.length > 0 ? `Are these ${more.length + 1} releases out?` : `Is the release of "${first?.title}" out?`)
/** Why it can't be approved again. */
export const startedLabel = ({ by, byItself }: NonNullable<NewTicketPlan['approved']>): string => (byItself ? 'This plan started by itself already' : `${by} already approved this plan`)
export const START_QUESTION = 'Can Kiln start this plan?'

export function whyNotClear({ unclear, loops }: PlanOrder): string | undefined {
  if (unclear.length > 0) return unclear.length === 1 ? "1 ticket's order isn't clear" : `The order of ${unclear.length} tickets isn't clear`
  return loops.length > 0 ? 'Some tickets wait for each other' : undefined
}

/** For the Claude that writes your tickets. */
export function orderPrompt({ title, repo, path, source, tickets }: TicketPlan, { unclear, loops }: PlanOrder): string {
  const points = [...unclear.map(({ file, why }) => `- ${file}: ${why.join('. ')}.`), ...loops.map((loop) => `- ${loop}`)]
  const isRefused = tickets.some(({ refused }) => refused)
  return `The tickets for "${title}" in ${repo} ${isRefused ? "can't be built as they are" : "don't make clear in which order they must be built"}${path ? `. They are in ${path}` : ''}:

${points.join('\n')}

${isRefused ? 'Correct what is wrong with their repositories, and ask me if you are not sure. ' : ''}For each ${isRefused ? 'ticket without a clear order' : 'of these tickets'}, work out which other tickets must be merged before it can start. ${source ? 'Set it with GitHub\'s own "Blocked by" link, or write it into the issue as one line, such as "**Blocked by:** #12, #13". Write' : 'Write that into its file as one line, such as "**Blocked by:** 01, 02" with the numbers of those files, or'} "**Blocked by:** None" if it can start at once. Tickets must not wait for each other. Change nothing else.`
}

/** What can run at the same time. The first step can start at once, and every other one waits for something in the one before. */
export interface PlanStep {
  tickets: PlannedTicket[]
  /** The keys of work outside the plan that something waits for. Only in the first step. */
  outside: string[]
}

/** The plan as steps. It needs a clear order. What was done before you approved the plan holds nothing up. */
export function stepsOf({ tickets, approved }: NewTicketPlan, tasks: PlanTasks): PlanStep[] {
  const byKey = new Map(tickets.map((ticket) => [ticket.key, ticket]))
  const steps: PlanStep[] = []
  const stepAt = (at: number) => (steps[at] ??= { tickets: [], outside: [] })
  const places = new Map<string, number>()
  const placeOf = (key: string): number => {
    const known = places.get(key)
    if (known !== undefined) return known
    // Only a loop comes back here, and that is no clear order.
    places.set(key, 0)
    const place = Math.max(-1, ...openBlockers(byKey.get(key), approved, tasks).map(placeOf)) + 1
    places.set(key, place)
    return place
  }
  for (const ticket of tickets) stepAt(placeOf(ticket.key)).tickets.push(ticket)
  for (const [key, place] of places) if (!byKey.has(key)) stepAt(place).outside.push(key)
  return steps
}

/** What a ticket waits for, without what was already done when you approved the plan. */
export const openBlockers = (ticket: PlannedTicket | undefined, approved: NewTicketPlan['approved'], tasks: PlanTasks): string[] =>
  (ticket?.blockedBy ?? []).filter((key) => approved !== undefined || tasks[key]?.state !== 'done' || ticket?.needsRelease?.includes(key))

/** The releases that a ticket still needs, by the key of what they are of. */
export const missingReleases = ({ tickets, releases = {}, waived = [] }: NewTicketPlan, key: string): string[] =>
  (tickets.find((ticket) => ticket.key === key)?.needsRelease ?? []).filter((other) => !releases[other] && !waived.includes(other))
