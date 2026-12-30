// How tasks read on the page. No React in here, so tests can call it directly.
import type { Rerun } from '../../src/past-tasks.js'
import { endedDifferently, repeatedChecks, repeatedLabel, SUGGESTION } from '../../src/suggested.js'
import {
  FOREMAN, isDecision, NEXT_STAGE, NONE,
  ANSWERED, checkLabel, openRound, isFinal, keyLabel, kindKey, nameLabel, needsYou, SCHEDULE, isPaused, ownFailures, pullRequestChecks, sinceAsked, TAKEN_OVER, type HistoryEntry, type MainNews, type PlanLimit, type PlanPause, type PlanWindow, type PullNews, type PullRequestCheck, type CurrentCheck, type SourceStatus, type StageFile, type StageSummary, type SteppedIn, type Task, type TestChanges, type TaskDetails, type TaskRecord, type Undone, type TaskState, type TaskSummary,
  type Usage, type VisitActivity,
  newTestsLabel,
} from '../../src/task.js'
import { unreadyIn, type PlannedTicket, type PlanStep, type PlanTasks, type TicketPlan } from '../../src/plan.js'
import type { Actor, Thread } from '../../src/open-pull-request.js'
import { findComment, isForYou, isRoundAsked } from '../../src/open-pull-request.js'
import { VERDICT_LABELS } from '../../src/update.js'

export type Tone = 'outline' | 'live' | 'pass' | 'changes' | 'human' | 'destructive'

const STATES: Record<TaskState, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'outline' },
  blocked: { label: 'Blocked', tone: 'outline' },
  running: { label: 'Running', tone: 'live' },
  waiting: { label: 'Needs you', tone: 'human' },
  stuck: { label: 'Stuck', tone: 'destructive' },
  in_review: { label: 'In review', tone: 'live' },
  done: { label: 'Done', tone: 'outline' },
  rejected: { label: 'Rejected', tone: 'outline' },
  failed: { label: 'Failed', tone: 'destructive' },
  cancelled: { label: 'Cancelled', tone: 'outline' },
}
export const stateLabel = (state: TaskState) => STATES[state].label
/** The same, but it tells a task that waits for a limit of your Claude plan from one that hasn't started. */
export const taskLabel = (task: Pick<TaskSummary, 'state' | 'reason' | 'isHeld'>) => (isPaused(task) || task.isHeld ? 'Paused' : stateLabel(task.state))
export const stateTone = (state: TaskState) => STATES[state].tone

/** Who acts next on a pull request, as a name and as a title. */
export const ACTORS: Record<Actor, { label: string; next: string; tone: Tone }> = {
  you: { label: 'You', next: "You're next on the pull request", tone: 'human' },
  kiln: { label: 'Kiln', next: 'Kiln works on the pull request', tone: 'live' },
  checks: { label: 'Checks', next: "The pull request waits for GitHub's checks", tone: 'outline' },
  reviewer: { label: 'Reviewer', next: 'The pull request waits for a reviewer', tone: 'outline' },
}

export const THREAD_STATES: Record<Thread['state'], { label: string; tone: Tone }> = {
  open: { label: 'Waits for you', tone: 'human' },
  changed: { label: 'New commit since', tone: 'outline' },
  answered: { label: 'Answered', tone: 'pass' },
  quiet: { label: 'No answer needed', tone: 'outline' },
  kiln: { label: 'Waits for Kiln', tone: 'live' },
  resolved: { label: 'Resolved', tone: 'pass' },
}

export function threadsLabel(threads: Thread[]): string {
  if (threads.length === 0) return 'Nobody has commented yet.'
  const [forYou, forKiln] = (['open', 'kiln'] as const).map((state) => threads.filter((thread) => thread.state === state).length)
  const waiting = [forYou ? `${forYou} waiting for you` : '', forKiln ? `${forKiln} waiting for Kiln` : ''].filter(Boolean)
  return `${threads.length === 1 ? '1 thread' : `${threads.length} threads`}, ${waiting.join(' and ') || 'none waiting for an answer'}.`
}

/** What a round's visits start with, such as `round#2/fix#1`. */
const IN_ROUND = /^round#(\d+)\//

/** `delivery#1/build#2` reads as `delivery / build, try 2`, and `round#2/fix#1` as `round 2 / fix`. */
export function visitLabel(visit: string): string {
  return visit
    .replace(IN_ROUND, 'round $1/')
    .split('/')
    .map((part) => {
      const [id = '', count] = part.split('#')
      const name = id.replaceAll('_', ' ')
      // Each of these is another choice, and no new try at the last one.
      if (id === FOREMAN) return name
      return Number(count ?? 1) > 1 ? `${name}, try ${count}` : name
    })
    .join(' / ')
}

export function sourceLabel({ source, dedupeKey, pull, others = [] }: Pick<Task, 'source' | 'dedupeKey' | 'pull' | 'others'>): string {
  if (pull) return `Pull request #${pull.number} by ${pull.author}`
  if (source === 'manual') return 'Added here'
  if (source === SUGGESTION) return `Suggested in task #${/^suggestion:(\d+)/.exec(dedupeKey)?.[1] ?? ''}`
  if (source === SCHEDULE) return dedupeKey.includes(':now:') ? 'Started with “Run now”' : 'Started on schedule'
  if (source === 'markdown') return dedupeKey.replace(/^markdown:|#\w+$/g, '')
  const name = source === 'github' ? 'GitHub' : capitalize(source)
  return `${name} ${dedupeKey.replace(`${source}:`, '')}${others.length > 0 ? ` and ${others.length} more` : ''}`
}

/** `https://github.com/me/app/pull/12` is `Pull request #12`. */
export const pullRequestLabel = (url: string) => `Pull request #${url.split('/').at(-1)}`

/** The agent doesn't always report a price, so tokens stand in for it. */
export function costLabel({ usd, tokens }: Usage): string {
  if (usd !== undefined) return usd > 0 && usd < 0.01 ? '< $0.01' : `$${usd.toFixed(2)}`
  return tokens === 0 ? '–' : `${tokensLabel(tokens)} tokens`
}

export const tokensLabel = (tokens: number) => (tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`)

const clock = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The time for today, and the day for anything older. */
export const ticketCount = (count: number): string => (count === 1 ? '1 ticket' : `${count} tickets`)

export const taskCount = (count: number): string => (count === 1 ? '1 task' : `${count} tasks`)

/** How the agents that read a plan's tickets are doing. Undefined when none was asked to. */
export function ticketCheckLabel(plan: TicketPlan): string | undefined {
  const checks = Object.values(plan.checks ?? {})
  if (checks.length === 0) return undefined
  const [done, failed, unready] = [checks.filter(({ state }) => state === 'done').length, checks.filter(({ state }) => state === 'failed').length, unreadyIn(plan).length]
  if (done + failed < checks.length) return `Agents are reading the tickets. ${done + failed} of ${checks.length} are done.`
  const usage = checks.reduce<Usage>(
    (sum, check) => {
      const own = 'usage' in check ? check.usage : undefined
      return { tokens: sum.tokens + (own?.tokens ?? 0), usd: own?.usd === undefined ? sum.usd : (sum.usd ?? 0) + own.usd }
    },
    { tokens: 0 },
  )
  const ready = done - unready
  const parts = [ready > 0 && `${ticketCount(ready)} ready`, unready > 0 && `${ticketCount(unready)} not ready`, failed > 0 && `${ticketCount(failed)} couldn't be checked`].filter(Boolean)
  return `Checked by an agent: ${parts.join(', ')}. That took ${costLabel(usage)}.${unready > 0 ? ' If you approve now, each one that isn\'t ready comes to your Inbox when its task starts.' : ''}`
}

/** Such as "2 of 5 merged, 1 running". Zeros are left out, except for what is merged. */
export function progressLabel(tasks: Pick<TaskSummary, 'state' | 'turn'>[]): string {
  const count = (...states: TaskState[]) => tasks.filter(({ state }) => states.includes(state)).length
  const forYou = tasks.filter(isForYou).length
  const parts: [number, string][] = [
    [forYou, forYou === 1 ? 'needs you' : 'need you'],
    [count('running'), 'running'],
    [tasks.filter((task) => task.state === 'in_review' && !isForYou(task)).length, 'in review'],
    [count('queued'), 'queued'],
    [count('blocked'), 'blocked'],
    [count('rejected', 'cancelled'), 'dropped'],
  ]
  return [`${count('done')} of ${tasks.length} merged`, ...parts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`)].join(', ')
}

/** What these keys stand for, in words. */
export const keyNames = (keys: string[], tickets: PlannedTicket[], tasks: PlanTasks): string => keys.map((key) => keyName(key, tickets, tasks)).join(', ')

function keyName(key: string, tickets: PlannedTicket[], tasks: PlanTasks): string {
  const inside = tickets.find((ticket) => ticket.key === key)
  if (inside) return inside.title
  const task = tasks[key]
  return task ? `${task.title} (task ${task.id}, not in this plan)` : `${keyLabel(key)} (not in this plan)`
}

/** What ending a plan does to its tasks. */
export function endLabel({ tickets }: TicketPlan, tasks: PlanTasks): string {
  const open = tickets.flatMap(({ key }) => tasks[key] ?? []).filter(({ state }) => !isFinal(state))
  const reviewed = open.filter(({ pullRequest }) => pullRequest !== undefined).length
  const rest = open.length - reviewed
  const parts = [
    rest > 0 && `${rest === 1 ? '1 task is' : `${rest} tasks are`} cancelled, and can't be started again.`,
    reviewed > 0 && `${reviewed === 1 ? '1 task has' : `${reviewed} tasks have`} a pull request. ${reviewed === 1 ? 'It stays' : 'They stay'} open on GitHub, and Kiln goes on with ${reviewed === 1 ? 'it' : 'them'} until you merge or close ${reviewed === 1 ? 'it' : 'them'}.`,
    'What is merged stays merged.',
  ]
  return parts.filter(Boolean).join(' ')
}

/** What approving a plan does, from its steps. */
export function startLabel([first, ...later]: PlanStep[], atOnce?: number): string {
  const now = first?.tickets.length ?? 0
  const releases = new Set([first, ...later].flatMap((step) => step?.tickets.flatMap(({ needsRelease = [] }) => needsRelease) ?? [])).size
  const rest = later.reduce((sum, { tickets }) => sum + tickets.length, 0)
  const limit = atOnce !== undefined && now > atOnce ? `, up to ${atOnce} at the same time` : ''
  const others = rest === 0 ? '' : ` ${rest === 1 ? 'The other one starts' : `The other ${rest} start`} once everything ${rest === 1 ? 'it waits' : 'they wait'} for is merged.${releases > 0 ? ` Kiln then asks you whether ${releases === 1 ? 'a release that is needed is' : `${releases} releases that are needed are`} out.` : ''}`
  if (now === 0) return `No ticket can start at once. ${rest === 1 ? 'It starts' : 'They start'} once the work outside this plan is done.`
  return `${now === 1 ? '1 ticket starts' : `${now} tickets start`} now${limit}.${others}`
}

export function whenLabel(iso: string, now: Date): string {
  const at = new Date(iso)
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (at >= midnight) return clock(at)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (at >= yesterday) return 'Yesterday'
  const year = at.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return at.toLocaleDateString([], { day: 'numeric', month: 'short', year })
}

/** A time in the next 24 hours, such as `at 14:05` or `tomorrow at 09:12`. */
export function soonLabel(iso: string, now: Date): string {
  const at = new Date(iso)
  return `${at.getDate() === now.getDate() ? '' : 'tomorrow '}at ${clock(at)}`
}

/** A time in the next days, such as `at 14:05` or `on Tuesday at 09:12`. */
export function resetLabel(iso: string, now: Date): string {
  const at = new Date(iso)
  const inDays = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days)
  if (at < inDays(2)) return soonLabel(iso, now)
  // A week from now has the same name as today.
  return at < inDays(7) ? `on ${at.toLocaleDateString([], { weekday: 'long' })} at ${clock(at)}` : `on ${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${clock(at)}`
}

/** A time that has passed, such as `at 07:00` today or `on 4 Jan at 07:00`. */
export function dueLabel(iso: string, now: Date): string {
  const at = new Date(iso)
  return at.toDateString() === now.toDateString() ? `at ${clock(at)}` : `on ${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${clock(at)}`
}

const planLimitName = (limit: PlanLimit | undefined) => (limit ? `Claude's ${limit} limit` : "Claude's usage limit")

/** Such as `Claude's 5-hour limit: 42% used, resets at 14:05`. */
export const windowLabel = ({ limit, used, resetsAt }: PlanWindow, now: Date) =>
  `${planLimitName(limit)}: ${Math.min(100, Math.floor(used * 100))}% used, resets ${resetLabel(resetsAt, now)}`

/** What you see while a limit keeps agents from starting. */
export const pauseLabel = ({ limit, until }: PlanPause, now: Date) => ({
  title: `${planLimitName(limit)} is reached`,
  text: `Kiln goes on by itself ${resetLabel(until, now)}. Until then it starts no agents. Every finished stage is kept.`,
})

export function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`
}

const timesLabel = (count: number) => (count === 0 ? 'never' : count === 1 ? 'once' : `${count} times`)

/** Such as `2 approvals, helped once`. */
export const steppedInLabel = ({ approvals, questions, help, sentBack }: SteppedIn): string =>
  [
    approvals > 0 && `${approvals} ${approvals === 1 ? 'approval' : 'approvals'}`,
    questions > 0 && `${questions} ${questions === 1 ? 'question' : 'questions'}`,
    help > 0 && `helped ${timesLabel(help)}`,
    sentBack > 0 && `sent it back ${timesLabel(sentBack)}`,
  ]
    .filter(Boolean)
    .join(', ') || 'never'

/** How merged work was undone. */
export const undoneLabel = (undone: Undone): string =>
  undone.how === 'reverted' ? `${undone.by} reverted it on ${new Date(undone.at).toLocaleDateString([], { day: 'numeric', month: 'long' })}, with commit ${undone.commit.slice(0, 7)}.` : 'Most of its lines were gone 30 days after the merge.'

/** The factory of a rerun, by its folder or as one of the versions that Kiln keeps. */
export function factoryLabel({ factory: { version, folder } }: Pick<Rerun, 'factory'>): string {
  const code = version.slice(0, 7)
  return folder.endsWith(`/factories/${version}`) ? `version ${code} of your factory` : `${folder}, version ${code}`
}

/** What a task that has ended took, beside its time and cost. */
export function recordFacts({ workMs, yourMs, unknownCosts, steppedIn, wentBack, rounds }: TaskRecord, isRerun = false): [string, string][] {
  return [
    ...(unknownCosts > 0 ? [['Cost not known for', `${unknownCosts} ${unknownCosts === 1 ? 'stage' : 'stages'}`] as [string, string]] : []),
    ['Agents worked', durationLabel(workMs)],
    ...(isRerun
      ? [['Kiln answered itself', steppedInLabel(steppedIn)] as [string, string]]
      : [['Waited for you', yourMs === 0 ? 'never' : waitLabel(yourMs)] as [string, string], ['You stepped in', steppedInLabel(steppedIn)] as [string, string]]),
    ['Work went back', timesLabel(wentBack)],
    ...(rounds > 0 ? [['Rounds', String(rounds)] as [string, string]] : []),
  ]
}

/** How long something has waited. Seconds would only be restless. */
export const waitLabel = (ms: number) => (ms < 60_000 ? 'under a minute' : durationLabel(ms).replace(/ \d+s$/, ''))

/** What Kiln checks at the moment, such as `Check 2 of 3`. The command and its time come after it. */
export function currentCheckLabel({ place, onOldCode, update }: CurrentCheck): string {
  const what = place ? `Check ${place.number} of ${place.of}` : 'Setup for the checks'
  if (update) return `${what} ${update} the update`
  return onOldCode ? `${what} on the old code` : what
}

export interface Totals {
  running: number
  queued: number
  blocked: number
  waiting: number
  usage: Usage
}

export function totals(tasks: TaskSummary[]): Totals {
  const count = (state: TaskState) => tasks.filter((task) => task.state === state).length
  const priced = tasks.flatMap(({ usage }) => (usage.usd === undefined ? [] : [usage.usd]))
  return {
    running: count('running'),
    queued: count('queued'),
    blocked: count('blocked'),
    waiting: tasks.filter(isForYou).length,
    usage: {
      tokens: tasks.reduce((sum, { usage }) => sum + usage.tokens, 0),
      ...(priced.length > 0 ? { usd: priced.reduce((sum, usd) => sum + usd, 0) } : {}),
    },
  }
}

export interface StageResult {
  visit: string
  name: string
  value: unknown
}

/** What the stages produced, or only what one visit did. */
export function outputsOf(history: HistoryEntry[], visit?: string): StageResult[] {
  return history.flatMap((entry) =>
    entry.type === 'visit.finished' && (visit === undefined || entry.visit === visit)
      ? Object.entries(entry.output).map(([name, value]) => ({ visit: entry.visit, name, value }))
      : [],
  )
}

/** The files that visits handed over, or only those of one visit. */
export function filesOf(history: HistoryEntry[], visit?: string): { visit: string; files: StageFile[] }[] {
  return history.flatMap((entry) =>
    entry.type === 'visit.finished' && entry.files && (visit === undefined || entry.visit === visit) ? [{ visit: entry.visit, files: entry.files }] : [],
  )
}

/** The kinds that Kiln shows as a picture. */
export const isPicture = (name: string) => /\.(?:gif|jpe?g|png|webp)$/i.test(name)

export function sizeLabel(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  return bytes < 1_000_000 ? `${Math.round(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`
}

export interface RanWith {
  /** Such as `Kiln 2.0.0, yak 0.12.0, Claude Code 2.1.0`. */
  tools: string
  visits: { visit: string; models: string }[]
}

const helpersLabel = ({ count, models }: { count: number; models: string[] }) =>
  `, with ${count === 1 ? '1 agent' : `${count} agents`} that it started${models.length > 0 ? ` (also used ${models.join(', ')})` : ''}`

/** What each visit ran with. Visits in a row with the same tools are together. Older ones without a record are left out. */
export function ranWith(history: HistoryEntry[]): RanWith[] {
  const groups: RanWith[] = []
  let claudeCode: string | undefined
  for (const started of history) {
    if (started.type !== 'visit.started' || !started.versions) continue
    const { visit, versions } = started
    const ended = history.find((entry) => 'agent' in entry && entry.agent && entry.visit === visit)
    const agent = ended && 'agent' in ended ? ended.agent : undefined
    // Known once the visit has ended. Until then it is most likely the same.
    claudeCode = agent?.claudeCode ?? claudeCode
    const tools = [`Kiln ${versions.kiln}`, `yak ${versions.yak}`, ...(claudeCode ? [`Claude Code ${claudeCode}`] : [])].join(', ')
    const models = (agent?.models?.join(', then ') || 'model not known') + (agent?.helpers ? helpersLabel(agent.helpers) : '')
    const last = groups.at(-1)
    if (last?.tools === tools) last.visits.push({ visit, models })
    else groups.push({ tools, visits: [{ visit, models }] })
  }
  return groups
}

type Asked = Extract<HistoryEntry, { type: 'question.asked' }>
type Replied = Extract<HistoryEntry, { type: 'question.answered' }>
type Unready = Extract<HistoryEntry, { type: 'ticket.unready' }>
type TicketMoved = Extract<HistoryEntry, { type: 'ticket.changed' | 'ticket.accepted' }>
type Opened = Extract<HistoryEntry, { type: 'approval.opened' }>
type Answered = Extract<HistoryEntry, { type: 'approval.answered' }>
type TakenOver = Extract<HistoryEntry, { type: 'pull_request.taken_over' }>
type ReadyAnswered = Extract<HistoryEntry, { type: 'pull_request.ready_answered' }>
type RoundAnswered = Extract<HistoryEntry, { type: 'round.answered' }>
type Helped = Extract<HistoryEntry, { type: 'retried' | 'rounds.added' }>

/** The approval the task waits on. */
export function openApproval({ task, history }: Pick<TaskDetails, 'task' | 'history'>): Opened | undefined {
  const last = waitsOn(task, history)
  return last?.type === 'approval.opened' ? last : undefined
}

/** What an agent asked, while the task waits for the answer. */
export function openQuestion({ task, history }: Pick<TaskDetails, 'task' | 'history'>): Asked | undefined {
  const last = waitsOn(task, history)
  return last?.type === 'question.asked' ? last : undefined
}

/** What the ticket lacks, while the task waits for that. */
export function openTicket({ task, history }: Pick<TaskDetails, 'task' | 'history'>): Unready | undefined {
  const last = waitsOn(task, history)
  return last?.type === 'ticket.unready' ? last : undefined
}

const CLOSED_BY = {
  'approval.opened': ['approval.answered'],
  'question.asked': ['question.answered'],
  'ticket.unready': ['ticket.changed', 'ticket.accepted'],
} as const

/** Stages that ran at the same time can each have asked something. The task names the one that comes first. */
function waitsOn(task: Task, history: HistoryEntry[]): Opened | Asked | Unready | undefined {
  if (task.state !== 'waiting') return undefined
  const open = sinceAsked(history).filter((entry): entry is Opened | Asked | Unready => {
    if (!(entry.type in CLOSED_BY)) return false
    const { type, visit } = entry as Opened | Asked | Unready
    return !history.some((other) => 'visit' in other && other.visit === visit && (CLOSED_BY[type] as readonly string[]).includes(other.type))
  })
  return open.find((entry) => 'question' in entry && entry.question === task.reason) ?? open.at(-1)
}

/** Why the task no longer waits, for a page that still shows its question. */
export function whyClosed({ task, history }: Pick<TaskDetails, 'task' | 'history'>): string {
  const last = history.findLast(
    (entry): entry is Answered | Replied | Helped | TakenOver | TicketMoved | ReadyAnswered | RoundAnswered =>
      ['approval.answered', 'question.answered', 'retried', 'rounds.added', 'pull_request.taken_over', 'pull_request.ready_answered', 'round.answered', 'ticket.changed', 'ticket.accepted'].includes(entry.type),
  )
  if (last?.type === 'round.answered') return `${last.by} already ${last.answer === 'approve' ? 'agreed to this round' : 'sent this round back'}.${last.note ? ` Their note: ${last.note}` : ''}`
  if (last?.type === 'pull_request.ready_answered') return `${last.by} already ${last.isReady ? 'marked the pull request as ready for review' : 'said that it stays a draft for now'}.`
  if (history.some(({ type }) => type === 'pull_request.ready_asked') && task.state === 'in_review') return 'Something changed on the pull request, so Kiln no longer asks this.'
  if (!last || task.state === 'cancelled') return `This task is ${stateLabel(task.state).toLowerCase()}.`
  if (last.type === 'question.answered') return `${last.by} already answered this: ${last.answer}`
  if (last.type === 'pull_request.taken_over') return `${last.by} took over the pull request.`
  if (last.type === 'ticket.changed') return 'The ticket was changed, so Kiln checks it again.'
  const did = last.type === 'ticket.accepted' ? 'sent on' : last.type === 'approval.answered' ? ANSWERED[last.answer] : last.type === 'retried' ? 'retried' : 'allowed more rounds for'
  return `${last.by} already ${did} this.${last.note ? ` Their note: ${last.note}` : ''}`
}

export type Try = { visit: string } & ({ outputs: StageResult[] } | { failure: string })

/** Every time the task was at the same stage as this visit, oldest first. */
export function triesOf(history: HistoryEntry[], visit: string): Try[] {
  const place = placeName(visit)
  const visits = new Set<string>()
  // A visit to a group has no entry of its own, only the visits inside it.
  for (const entry of history) {
    if (entry.type !== 'visit.started') continue
    const here = entry.visit.split('/').slice(0, visit.split('/').length).join('/')
    if (placeName(here) === place) visits.add(here)
  }
  return [...visits].flatMap((here): Try[] => {
    const inside = history.filter((entry) => 'visit' in entry && entry.visit !== undefined && (entry.visit === here || entry.visit.startsWith(`${here}/`)))
    const last = inside.findLast((entry) => entry.type === 'visit.finished' || entry.type === 'visit.failed' || entry.type === 'visit.refused')
    if (last && last.type !== 'visit.finished') return [{ visit: here, failure: last.reason }]
    return last ? [{ visit: here, outputs: outputsOf(inside) }] : []
  })
}

export interface RoundView {
  round: number
  reason: string
  note?: string
  change: string
  /** Where GitHub shows the change. */
  link?: string
  result: string
  /** The visit that says the most about it: the last one that changed something, or else the last one. */
  visit?: string
  testChanges?: TestChanges
  /** What it said to each comment. */
  answers: { comment: number; file?: string; line?: number; url?: string; by?: string; said: string; fixed: boolean; reply: string }[]
}

/** The rounds on the pull request, oldest first. */
export function roundsOf({ task, history }: Pick<TaskDetails, 'task' | 'history'>): RoundView[] {
  return history.flatMap((started, index): RoundView[] => {
    if (started.type !== 'round.started') return []
    const { round, commit, position } = started
    const failed = ownFailures(pullRequestChecks(history, position))
    // You started it yourself, or allowed it.
    const before = history[index - 1]
    const helped = before?.type === 'retried' || before?.type === 'rounds.added' ? before : undefined
    const finished = history.find((entry) => entry.type === 'round.finished' && entry.round === round)
    const end = finished?.type === 'round.finished' ? finished : undefined
    const visits = history.flatMap((entry) => (entry.type === 'visit.finished' && entry.visit.startsWith(`round#${round}/`) ? [entry] : []))
    const isPushed = end?.result === 'pushed'
    const comments = started.comments?.length ?? 0
    const reasons = [started.update && (started.update === 'conflicts' ? 'It conflicted with the main branch' : 'It had to be brought up to date with the main branch'), !started.update && failed.length > 0 && `${failed.map(({ name }) => name).join(', ')} failed`, comments > 0 && (comments === 1 ? '1 comment to answer' : `${comments} comments to answer`)].filter((reason) => typeof reason === 'string')
    const answers = (end?.answers ?? []).map((answer) => {
      const about = findComment(history, answer.comment)
      const { file, line } = about?.type === 'pull_request.commented' ? about : {}
      return { ...answer, file, line, url: about?.url, by: about?.by, said: about?.text ?? '' }
    })
    return [
      {
        round,
        answers,
        reason: reasons.length > 0 ? listLabel(reasons) : helped ? `${helped.by} asked for it` : 'Not known',
        note: helped?.note,
        change: isPushed ? changeLabel(end) : 'Nothing was pushed.',
        link: isPushed ? `${task.pullRequest?.replace(/\/pull\/\d+$/, '')}/compare/${commit}...${end.commit}` : undefined,
        result: roundResult(end, task, history),
        visit: (visits.findLast((entry) => entry.commit !== undefined) ?? visits.at(-1))?.visit,
        testChanges: end?.testChanges,
      },
    ]
  })
}

type RoundFinished = Extract<HistoryEntry, { type: 'round.finished' }>

const changeLabel = ({ commit, size }: RoundFinished) =>
  `Commit ${commit.slice(0, 7)}${size ? `: ${size.files === 1 ? '1 file' : `${size.files} files`}, +${size.added} −${size.removed}` : ''}.`

function roundResult(end: RoundFinished | undefined, { state }: Task, history: HistoryEntry[]): string {
  if (!end && isRoundAsked({ state }, history)) return 'It is ready, and waits for you to look at it.'
  if (!end) return isFinal(state) ? 'The task ended before it was done.' : needsYou(state) ? 'It stopped before it was done.' : "It isn't done yet."
  if (end.result === 'unchanged') return end.answers?.length ? 'It changed nothing, and answered the comments.' : 'It changed nothing.'
  if (end.result === 'stopped') return 'It was dropped, because the pull request changed or was taken over.'
  // Up to the next change, by whoever made it.
  const next = history.find((entry) => entry.position > end.position && (entry.type === 'round.started' || entry.type === 'pull_request.pushed'))
  const checked = history.findLast((entry) => entry.type === 'pull_request.checked' && entry.commit === end.commit && entry.position > end.position && entry.position < (next?.position ?? Infinity))
  return checked?.type === 'pull_request.checked' ? pullRequestChecksLabel(checked.checks) : next ? 'It was changed again before the checks ended.' : "GitHub's checks haven't ended yet."
}

/** A visit without its counts, such as `delivery/build`. */
const placeName = (visit: string) => visit.replaceAll(/#\d+/g, '')

export interface PathStep {
  key: string
  name: string
  detail: string
  state: 'done' | 'now' | 'failed' | 'later'
}

/** A place in the workflow. `path` is a visit without its counts, such as `delivery/build`. */
type Place = { path: string; /** The parallel group it is in. */ beside?: string } & ({ stage: StageSummary } | { approval: string })

/** Every stage and approval as work moves through them. */
function placesIn(stages: StageSummary[], prefix = '', beside?: string): Place[] {
  return stages.flatMap((stage): Place[] => {
    const path = `${prefix}${stage.name}`
    const inside = stage.stages ? placesIn(stage.stages, `${path}/`, stage.parallel ? path : undefined) : [{ path, stage, beside }]
    return [...inside, ...stage.approvals.map(({ name }) => ({ path: `${path}/${name}`, approval: name, beside }))]
  })
}

type Chance = 'sure' | 'maybe' | 'none'

/** Whether the task still gets to a place, coming from another one, or else from the start. Both are paths without counts. */
function chanceOf(path: string, from: string | undefined, stages: StageSummary[]): Chance {
  const [name, ...rest] = path.split('/')
  const stage = stages.find((each) => each.name === name)
  // What is left of the path is an approval, which comes with its stage.
  if (!stage) return 'sure'
  const [start, ...inside] = from?.split('/') ?? []
  if (start === name) return chanceOf(rest.join('/'), inside.join('/'), stage.stages ?? [])
  const here = stages.find((each) => each.name === start) ?? stages[0]!
  const chance = here === stage ? 'sure' : chanceFrom(here.name, stage.name, stages)
  const within = chanceOf(rest.join('/'), undefined, stage.stages ?? [])
  return chance === 'none' || within === 'none' ? 'none' : chance === 'maybe' || within === 'maybe' ? 'maybe' : 'sure'
}

function chanceFrom(from: string, to: string, stages: StageSummary[]): Chance {
  // Without going past `to`, so that reaching the end shows a way around it.
  const seen = new Set([from])
  for (const name of seen) {
    if (name === to) continue
    const next = stages.find((stage) => stage.name === name)?.next
    if (!next && name !== 'end') return 'sure'
    next?.forEach((other) => seen.add(other))
  }
  return !seen.has(to) ? 'none' : seen.has('end') ? 'maybe' : 'sure'
}

/** Everywhere the task has been, in order and with every round, then what still lies ahead if nothing is sent back. */
export function pathOf({ stages, round, history, task }: TaskDetails, now: Date): PathStep[] {
  const open = round && openRound(history)
  const inRounds = round ? placesIn([round]) : []
  const places = [...placesIn(stages), ...inRounds]
  const placeOf = (visit: string) => places.findIndex(({ path }) => path === placeName(visit))
  const stepAt = (place: Place, visit: string) =>
    'stage' in place ? stageStep(place.stage, visit, history, task, now) : approvalStep(place.approval, visit, history, task)

  const all = history.flatMap((entry) => (entry.type === 'visit.started' || entry.type === 'approval.opened' ? [entry.visit] : []))
  // Choices of the foreman are no place in the workflow, so what lies ahead doesn't depend on them.
  const been = all.filter((visit) => !isDecision(visit))
  // What was cut off in an earlier review never goes on.
  const reviews = history.filter(({ type }) => type === 'review.asked')
  const reviewOf = (visit: string) => {
    const at = history.find((entry) => (entry.type === 'visit.started' || entry.type === 'approval.opened') && entry.visit === visit)?.position ?? Infinity
    return reviews.filter(({ position }) => position < at).length + 1
  }
  const last = sinceAsked(history).some((entry) => entry.type === 'visit.started') ? been.at(-1) : reviews.length > 0 ? undefined : been.at(-1)
  // In a parallel group, one that comes later in the list can be over already.
  const isOver = ({ path, beside }: Place) => {
    if (beside === undefined || last === undefined) return false
    const group = last.split('/').slice(0, beside.split('/').length).join('/')
    return been.some((visit) => placeName(visit) === path && visit.startsWith(`${group}/`))
  }
  const isRoundNew = open !== undefined && !last?.startsWith(`round#${open.round}/`)
  // Once the pull request is open, only an open round has something ahead.
  const toCome = open ? places.slice(isRoundNew ? places.length - inRounds.length : placeOf(last!) + 1) : task.pullRequest ? [] : places.slice(last === undefined ? 0 : placeOf(last) + 1, places.length - inRounds.length)
  const from = isRoundNew || last === undefined ? undefined : placeName(last)
  const ahead = (task.state === 'done' ? [] : toCome.filter((place) => isRoundNew || !isOver(place))).flatMap((place) => {
    const chance = chanceOf(place.path, from, isRoundNew && round ? [round] : round ? [...stages, round] : stages)
    return chance === 'none' ? [] : [{ place, chance }]
  })
  const tries = new Map<string, number>()
  const inRound = (step: PathStep, number: number | string | undefined) => (number === undefined ? step : { ...step, name: `Round ${number}: ${step.name}` })
  const inReview = (step: PathStep, number: number) => (reviews.length === 0 ? step : { ...step, name: `Review ${number}: ${step.name}` })
  return [
    ...all.flatMap((visit) => {
      if (isDecision(visit)) {
        const chooses = { name: FOREMAN, displayName: 'Choose what comes next', worker: workerOf(round ? [...stages, round] : stages, visit) ?? FOREMAN, approvals: [] }
        const step = inReview(inRound(stageStep(chooses, visit, history, task, now), IN_ROUND.exec(visit)?.[1]), reviewOf(visit))
        return [step.state === 'now' && reviewOf(visit) <= reviews.length ? { ...step, detail: 'stopped', state: 'failed' as const } : step]
      }
      const place = places[placeOf(visit)]
      if (!place) return []
      const number = IN_ROUND.exec(visit)?.[1]
      const review = reviewOf(visit)
      const here = `${number ?? ''} ${review} ${place.path}`
      const count = (tries.get(here) ?? 0) + 1
      tries.set(here, count)
      const found = inReview(inRound(stepAt(place, visit), number), review)
      const step = found.state === 'now' && review <= reviews.length ? { ...found, detail: 'stopped', state: 'failed' as const } : found
      return [count > 1 ? { ...step, name: `${step.name}, try ${count}` } : step]
    }),
    ...ahead.map(({ place, chance }) => {
      const step = inReview(inRound(stepAt(place, `${place.path} ahead`), open?.round), reviews.length + 1)
      // Bringing it up to date only needs an agent when something doesn't fit.
      return chance === 'maybe' || (isRoundNew && open.update) ? { ...step, detail: `${step.detail} · if needed` } : step
    }),
  ]
}

/** The step to show first: the one that needs you, or the one at work, or else the last one that has something to show. */
export function stepToShow(steps: PathStep[], details: TaskDetails): PathStep | undefined {
  const { history, help } = details
  const wanted = openApproval(details)?.about ?? openQuestion(details)?.visit ?? openTicket(details)?.visit ?? help?.visit
  // A visit to a group has no step of its own, only the visits inside it.
  const within = wanted && (steps.find(({ key }) => key === wanted) ?? steps.findLast(({ key }) => key.startsWith(`${wanted}/`)))
  const hasResult = ({ key }: PathStep) => history.some((entry) => (entry.type === 'visit.finished' || entry.type === 'visit.failed') && entry.visit === key)
  return within || steps.find(({ key, state }) => state === 'now' && history.some((entry) => entry.type === 'visit.started' && entry.visit === key)) || (steps.findLast(hasResult) ?? steps.find(({ state }) => state !== 'later'))
}

/** What happened during one step, apart from its start, its end and what it produced. */
export const eventsOf = (history: HistoryEntry[], key: string): HistoryEntry[] =>
  history.filter((entry) => 'visit' in entry && entry.visit === key && !SHOWN_ELSEWHERE.includes(entry.type))

const SHOWN_ELSEWHERE: HistoryEntry['type'][] = ['visit.started', 'visit.finished', 'checks.started', 'checks.finished']

/** One line on what is going on in a running stage. */
export function phaseLabel({ phase, lastAt }: VisitActivity, now: Date): string {
  if (phase === 'setup') return "The repository's own setup runs first, before the agent starts."
  if (phase === 'starting' || !lastAt) return 'The agent is being started.'
  const quiet = now.getTime() - Date.parse(lastAt)
  return quiet < 60_000 ? 'The agent is at work.' : `The agent is at work, but nothing new has come from it for ${durationLabel(quiet)}. A long command can take a while.`
}

export const TABS = ['result', 'changes', 'stages', 'history'] as const
export type Tab = (typeof TABS)[number]

/** Tabs that are gone, and the one that shows what they did now, so that an old link still opens it. */
const MOVED_TABS = new Map<string, Tab>([
  ['review', 'result'],
  ['pull-request', 'result'],
  ['ticket', 'result'],
  ['details', 'history'],
])

/** The tab in a page's address, such as `?tab=history`. */
export function tabIn(search: string): Tab | undefined {
  const params = new URLSearchParams(search)
  const tab = params.get('tab') ?? ''
  // The diff was one part of the Review tab.
  if (tab === 'review' && params.get('part') === 'changes') return 'changes'
  return TABS.find((name) => name === tab) ?? MOVED_TABS.get(tab)
}

/** A finished task opens on its result, like one whose work waits for your review. One at work opens on what it does now. */
export const firstTab = (state: TaskState, isReview: boolean): Tab => (isReview || isFinal(state) || state === 'in_review' ? 'result' : 'stages')

function stageStep(stage: StageSummary, visit: string, history: HistoryEntry[], task: Task, now: Date): PathStep {
  const step = { key: visit, name: stage.displayName ?? nameLabel(stage.name) }
  const started = history.find((e) => e.type === 'visit.started' && e.visit === visit)
  if (!started) return { ...step, detail: stage.worker, state: 'later' }
  const ended = history.find((e) => (e.type === 'visit.finished' || e.type === 'visit.failed') && e.visit === visit)
  const isUnready = history.some((e) => e.type === 'ticket.unready' && e.visit === visit)
  if (isUnready && !history.some((e) => (e.type === 'ticket.changed' || e.type === 'ticket.accepted') && e.visit === visit)) {
    return { ...step, detail: 'waits for a better ticket', state: task.state === 'waiting' ? 'now' : 'failed' }
  }
  const took = (until: number) => `${stage.worker} · ${durationLabel(until - Date.parse(started.at))}`
  if (ended?.type === 'visit.finished') {
    const detail = took(Date.parse(ended.at))
    const checked = history.findLast((e) => (e.type === 'checks.started' || e.type === 'checks.finished' || e.type === 'checks.failed') && e.visit === visit)
    if (checked?.type === 'checks.started' && task.state === 'running') return { ...step, detail: `${detail} · being checked`, state: 'now' }
    if (checked?.type === 'checks.finished' && checked.results.some(({ exitCode }) => exitCode !== 0)) return { ...step, detail: `${detail} · checks failed`, state: 'failed' }
    return { ...step, detail, state: 'done' }
  }
  if (ended) return { ...step, detail: took(Date.parse(ended.at)), state: 'failed' }
  if (history.some((e) => e.type === 'question.asked' && e.visit === visit)) {
    const isAnswered = history.some((e) => e.type === 'question.answered' && e.visit === visit)
    if (isAnswered) return { ...step, detail: `${stage.worker} · asked you`, state: 'done' }
    return { ...step, detail: 'waits for your answer', state: task.state === 'waiting' ? 'now' : 'failed' }
  }
  if (history.some((e) => e.type === 'visit.refused' && e.visit === visit)) return { ...step, detail: `${stage.worker} · its answer wasn't true`, state: 'failed' }
  // The next try has a step of its own once it starts.
  if (history.some((e) => e.type === 'visit.paused' && e.visit === visit)) return { ...step, detail: `${stage.worker} · paused at a limit`, state: isPaused(task) ? 'now' : 'done' }
  // It never ended, so either it is running or the task was stopped under it.
  if (task.state === 'running') return { ...step, detail: `${took(now.getTime())}, running`, state: 'now' }
  return { ...step, detail: `${stage.worker} · stopped`, state: 'failed' }
}

function approvalStep(name: string, visit: string, history: HistoryEntry[], task: Task): PathStep {
  const step = { key: visit, name: nameLabel(name) }
  const answered = history.find((e) => e.type === 'approval.answered' && e.visit === visit)
  if (answered?.type === 'approval.answered') {
    const detail = `${ANSWERED[answered.answer]} by ${answered.by}`
    const since = history.findLast((e) => (e.type === 'main.merged' || e.type === 'checks.started' || e.type === 'checks.finished') && e.visit === visit)
    if (since?.type === 'main.merged' && since.conflicts) return { ...step, detail: `${detail} · conflicts with ${since.branch}`, state: 'failed' }
    if (since?.type === 'checks.started' && task.state === 'running') return { ...step, detail: `${detail} · checked again`, state: 'now' }
    if (since?.type === 'checks.finished' && since.results.some(({ exitCode }) => exitCode !== 0)) return { ...step, detail: `${detail} · checks failed`, state: 'failed' }
    return { ...step, detail, state: answered.answer === 'reject' ? 'failed' : 'done' }
  }
  const isOpen = task.state === 'waiting' && history.some((e) => e.type === 'approval.opened' && e.visit === visit)
  return { ...step, detail: 'waits for you', state: isOpen ? 'now' : 'later' }
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** What approving does while the main branch has something new. Undefined when it hasn't. */
export function mainLabel({ branch, commits, conflicts }: MainNews): { title: string; text: string } | undefined {
  if (commits === 0) return undefined
  const title = `${branch} has ${commits === 1 ? '1 new commit' : `${commits} new commits`} since this work was done`
  if (conflicts.length > 0) return { title, text: `What is new conflicts with it in ${listLabel(conflicts)}. If you approve now, the work goes back to fit both together, and you are asked again.` }
  return { title, text: 'If you approve now, Kiln merges what is new first and runs the checks again. If those fail, the work goes back and you are asked again.' }
}

/** A reason in words, and below an empty line what a command printed. */
export function reasonParts(reason: string): { words: string; printed?: string } {
  const [words = '', ...rest] = reason.split('\n\n')
  const printed = rest.join('\n\n').trim()
  return printed ? { words, printed } : { words }
}

/** The history without lines that a later one makes useless: once something has ended, that says it all. */
export function historyLines(history: HistoryEntry[]): HistoryEntry[] {
  const hasEnded = (visit: string, ends: HistoryEntry['type'][]) => history.some((other) => 'visit' in other && other.visit === visit && ends.includes(other.type))
  return history.filter((entry) => {
    if (entry.type === 'visit.started') return entry.because !== undefined || !hasEnded(entry.visit, ['visit.finished', 'visit.failed', 'visit.refused', 'visit.paused', 'question.asked', 'ticket.unready'])
    if (entry.type === 'checks.started') return !hasEnded(entry.visit, ['checks.finished', 'checks.failed'])
    return describeEntry(entry) !== undefined
  })
}

/** What a task asks when its pull request waits only for your merge. */
export const CAN_MERGE = 'You can merge the pull request'

/** What a task needs you for, in one line. */
export function asksLabel({ turn, reason }: Pick<TaskSummary, 'turn' | 'reason'>): string | undefined {
  if (turn?.canMerge) return CAN_MERGE
  return turn?.hasReturned ? turn.why : reason && reasonParts(reason).words
}

/** Tasks by what they need: you, time to run, or nothing more. */
export function groupTasks(tasks: TaskSummary[]): { needsYou: TaskSummary[]; running: TaskSummary[]; finished: TaskSummary[] } {
  const rank = ({ state, turn }: TaskSummary) => (state === 'running' ? 0 : state === 'blocked' ? 3 : state === 'in_review' && turn?.who !== 'you' ? 2 : 1)
  return {
    // The longest wait first, as in the Inbox.
    needsYou: tasks.filter(isForYou).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)),
    // The rest keeps its order.
    running: tasks.filter((task) => !isForYou(task) && !isFinal(task.state)).sort((a, b) => rank(a) - rank(b)),
    finished: tasks.filter(({ state }) => isFinal(state)),
  }
}

/** The worker of the stage that a visit such as `delivery#1/build#2` is in. A group's worker leads its stages. */
export function workerOf(stages: StageSummary[], visit: string): string | undefined {
  let worker: string | undefined
  let inside: StageSummary[] | undefined = stages
  for (const part of visit.split('/')) {
    const name = part.replace(/#\d+$/, '')
    const stage: StageSummary | undefined = inside?.find((each) => each.name === name)
    // The lead of the group, which has no worker here when it is the whole workflow.
    if (name === FOREMAN) return worker ?? FOREMAN
    if (!stage) break
    worker = stage.worker
    inside = stage.stages
  }
  return worker
}

/** The item in its source, without the repository the page already shows: `#12` for `github:me/app#12`. */
export function issueLabel(task: Pick<Task, 'source' | 'dedupeKey' | 'repo'>): string | undefined {
  if (task.source === 'manual' || task.source === SCHEDULE || task.source === SUGGESTION) return undefined
  if (task.source === 'markdown') return sourceLabel(task)
  const key = task.dedupeKey.replace(`${task.source}:`, '')
  return key.startsWith(`${task.repo}#`) ? key.slice(task.repo.length) : key
}

/** One line of the task's history: who, and what happened. Undefined for what another line already says. */
export function describeEntry(entry: HistoryEntry): { who: string; text: string } | undefined {
  switch (entry.type) {
    case 'added':
      return { who: 'Kiln', text: 'Task added.' }
    case 'visit.started':
      return { who: visitLabel(entry.visit), text: entry.because ? `Started again. ${entry.because}` : 'Started.' }
    case 'repo.readable':
      return { who: 'Kiln', text: `Agents can read ${entry.repo} from now on, at commit ${entry.commit.slice(0, 7)}.` }
    case 'visit.finished':
      if (isDecision(entry.visit)) {
        const { to, reason } = entry.output[NEXT_STAGE] as { to: string; reason: string }
        return { who: visitLabel(entry.visit), text: `${to === NONE ? 'Chose none of the ways on.' : to === 'end' ? 'Chose to end this part of the work.' : `Chose ${nameLabel(to)} as the next stage.`} ${reason}` }
      }
      return { who: visitLabel(entry.visit), text: `Finished. Produced ${Object.keys(entry.output).join(', ')}.${entry.commit ? ` Its changes are commit ${entry.commit.slice(0, 7)}.` : ''}` }
    case 'visit.failed':
      return { who: visitLabel(entry.visit), text: `Failed. ${entry.reason}` }
    case 'visit.refused':
      return { who: visitLabel(entry.visit), text: `Its answer wasn't true, so it goes on. ${entry.reason}` }
    case 'visit.paused':
      return { who: visitLabel(entry.visit), text: `Paused, because ${planLimitName(entry.limit)} was reached.` }
    case 'question.asked':
      return { who: visitLabel(entry.visit), text: `Asked: ${entry.question}` }
    case 'question.answered':
      return { who: entry.by, text: `Answered: ${entry.answer}` }
    case 'ticket.unready':
      return { who: visitLabel(entry.visit), text: `The ticket isn't ready. ${entry.missing.join(' ')}` }
    case 'ticket.changed':
      return { who: 'Kiln', text: 'The ticket was changed, so it is checked again.' }
    case 'ticket.accepted':
      return { who: entry.by, text: `Sent the ticket on as it is.${entry.note ? ` ${entry.note}` : ''}` }
    case 'approval.opened':
      return { who: visitLabel(entry.visit), text: `Asked: ${entry.question}` }
    case 'approval.answered':
      if (entry.suggested) return { who: entry.by, text: `Made ${taskCount(entry.suggested.picked.length)} of the list, and turned down ${entry.suggested.turnedDown.length}.` }
      if (entry.posted) return { who: entry.by, text: `Posted the review on GitHub, with ${commentsLabel(entry.posted.comments.length)}.` }
      return { who: entry.by, text: `${capitalize(ANSWERED[entry.answer])}.${entry.note ? ` ${entry.note}` : ''}` }
    case 'checks.started':
      return { who: 'Kiln', text: `Runs the repository's checks on what ${visitLabel(entry.visit)} changed.` }
    case 'checks.finished': {
      const failed = entry.results.filter(({ exitCode }) => exitCode !== 0)
      if (failed.length === 0) return { who: 'Kiln', text: `All checks passed: ${entry.results.map(({ command }) => command).join(', ')}.${entry.newTests ? ` New tests: ${newTestsLabel(entry.newTests)}` : ''}` }
      return { who: 'Kiln', text: `Checks failed. ${failed.map((result) => `${result.command} ${checkLabel(result)}`).join(', ')}.` }
    }
    case 'checks.failed':
      return { who: 'Kiln', text: `Couldn't run the checks. ${entry.reason}` }
    case 'main.unchanged':
      return { who: 'Kiln', text: 'The main branch has nothing new, so the approved work goes on as it is.' }
    case 'main.merged': {
      const { branch, commit, conflicts } = entry
      return { who: 'Kiln', text: `Merged what is new on ${branch} as commit ${commit.slice(0, 7)}.${conflicts ? ` It conflicts in ${listLabel(conflicts)}, so the work goes back.` : ''}` }
    }
    case 'retried':
      return { who: entry.by, text: `${entry.visit ? `Had ${visitLabel(entry.visit)} done again` : 'Tried again'}.${entry.note ? ` ${entry.note}` : ''}` }
    case 'rounds.added':
      return { who: entry.by, text: `Allowed ${roundsLabel(entry.rounds)}.${entry.note ? ` ${entry.note}` : ''}` }
    case 'pull_request.opened':
      return { who: 'Kiln', text: `Opened ${entry.draft ? 'a draft pull request' : 'a pull request'}: ${entry.url}` }
    case 'pull_request.status':
      return entry.draft ? undefined : { who: 'GitHub', text: 'The pull request is ready for review.' }
    case 'pull_request.fetched':
      return { who: 'Kiln', text: `Got the code of the pull request, at commit ${entry.commit.slice(0, 7)}.` }
    case 'review.asked':
      if (entry.isUpdate) return { who: 'Kiln', text: 'The update changed or is open again, so Kiln tests it again.' }
      return entry.byHand ? { who: 'You', text: 'Asked for another review, by the link.' } : { who: 'GitHub', text: 'Your review was asked for again.' }
    case 'update.testing':
      return { who: 'Kiln', text: `Runs the repository's checks on the update, at commit ${entry.commit.slice(0, 7)}.${entry.hasConflicts ? ' It conflicts with the branch that it goes into.' : ''}` }
    case 'update.tested':
      // The end of the task says what came of it.
      return undefined
    case 'update.judged': {
      const { verdict, why, packages } = entry.verdict
      const attention = packages.filter(({ needsAttention }) => needsAttention).map(({ name }) => name)
      return { who: 'Kiln', text: `The verdict on the update: ${VERDICT_LABELS[verdict].toLowerCase()}. ${why}${attention.length > 0 ? ` To look at: ${listLabel(attention)}.` : ''}` }
    }
    case 'checks.repeated': {
      const mixed = repeatedChecks(entry.results).filter(endedDifferently)
      return { who: 'Kiln', text: `Ran the repository's checks several times on the same code. ${mixed.length === 0 ? 'Each ended the same way every time.' : `${mixed.map(repeatedLabel).join(', ')}.`}` }
    }
    case 'behavior.checked':
      return { who: 'Kiln', text: `Ran the repository's checks before the change, and all of them pass: ${entry.results.map(({ command }) => command).join(', ')}.` }
    case 'vulnerability.looked': {
      const { pulls, problem } = entry
      if (problem !== undefined) return { who: 'Kiln', text: `Couldn't look for pull requests of bots that may fix it already. ${problem}` }
      return { who: 'Kiln', text: pulls.length === 0 ? 'Looked for pull requests of bots that may fix it already. There are none.' : `Gave the agent the open pull requests of bots, which may fix it already: ${listLabel(pulls.map(({ number }) => `#${number}`))}.` }
    }
    case 'update.put_aside':
      return { who: entry.by, text: 'Put the update aside.' }
    case 'review.read': {
      const { comments, isRewritten } = entry.earlier
      if (comments.length === 0 && !isRewritten) return undefined
      return { who: 'Kiln', text: [comments.length > 0 && `Read your ${comments.length === 1 ? 'earlier comment' : `${comments.length} earlier comments`}.`, isRewritten && 'The history was rewritten since the last review, so this one looks at everything.'].filter(Boolean).join(' ') }
    }
    case 'pull_request.pushed': {
      const { by, commit, commits } = entry
      const did = commits === undefined ? 'Rewrote the branch' : `Pushed ${commits === 1 ? '1 commit' : `${commits} commits`}`
      return { who: by.length > 0 ? listLabel(by) : 'Someone', text: `${did}. Kiln goes on from commit ${commit.slice(0, 7)}.` }
    }
    case 'pull_request.checked':
      return { who: 'GitHub', text: `${pullRequestChecksLabel(entry.checks)} On commit ${entry.commit.slice(0, 7)}.` }
    case 'round.started':
      return { who: 'Kiln', text: `Started round ${entry.round} on the pull request, from commit ${entry.commit.slice(0, 7)}.${entry.update ? ' It merges the main branch first.' : ''}` }
    case 'round.asked':
      return { who: 'Kiln', text: `Round ${entry.round} answers people, so Kiln asked you to look at it first.` }
    case 'round.answered':
      return { who: entry.by, text: entry.answer === 'approve' ? `Agreed to round ${entry.round}.` : `Sent round ${entry.round} back. ${entry.note ?? ''}`.trim() }
    case 'round.finished': {
      if (entry.result === 'stopped') return { who: 'Kiln', text: `Stopped round ${entry.round}. What it did so far is dropped.` }
      if (entry.result === 'unchanged') return { who: 'Kiln', text: `Round ${entry.round} changed nothing.` }
      return { who: 'Kiln', text: `Pushed round ${entry.round} as commit ${entry.commit.slice(0, 7)}.${entry.testChanges ? ' It touches how the change is tested.' : ''}` }
    }
    case 'pull_request.replied':
      return { who: 'Kiln', text: 'Answered a comment on GitHub.' }
    case 'pull_request.ready_asked':
      return { who: 'Kiln', text: 'Asked whether the pull request is ready for review.' }
    case 'pull_request.ready_answered':
      return { who: entry.by, text: entry.isReady ? 'Marked the pull request as ready for review.' : 'Keeps it as a draft for now.' }
    case 'pull_request.threads':
      return undefined
    case 'pull_request.taken_over':
      return { who: entry.by, text: 'Took over the pull request. Kiln leaves its branch and comments alone.' }
    case 'pull_request.handed_back':
      return { who: entry.by, text: 'Handed the pull request back to Kiln.' }
    case 'pull_request.reviewed': {
      const did = { approved: 'Approved the pull request', 'changes requested': 'Asked for changes', commented: 'Reviewed the pull request' }[entry.verdict]
      return { who: entry.by, text: entry.text ? `${did}: ${shorten(entry.text)}` : `${did}.` }
    }
    case 'pull_request.commented': {
      const where = entry.file ? ` on ${entry.file}${entry.line ? `, line ${entry.line}` : ''}` : ''
      return { who: entry.by, text: `${entry.replyTo ? 'Replied' : 'Commented'}${where}: ${shorten(entry.text)}` }
    }
    case 'pull_request.merged':
      return { who: entry.by ?? 'GitHub', text: `Merged the pull request${entry.commit ? ` as commit ${entry.commit.slice(0, 7)}` : ''}.` }
    case 'pull_request.looked_back':
      if (entry.undone) return { who: 'Kiln', text: undoneLabel(entry.undone) }
      return { who: 'Kiln', text: entry.isFinal ? "Looked again after 30 days. The change wasn't undone." : 'The revert was reverted, so the change is there again.' }
    case 'undone.excused':
      return { who: entry.by, text: entry.isExcused ? "Said that undoing it wasn't Kiln's fault." : 'Said that it counts as undone after all.' }
    case 'pull_request.closed':
      // The end of the task says the same.
      return undefined
    case 'state': {
      // The pull request has a line of its own.
      if ((entry.to === 'in_review' && (!entry.reason || entry.reason === TAKEN_OVER)) || (entry.from === 'in_review' && entry.to === 'done')) return undefined
      if (entry.from === 'blocked' && entry.to === 'queued') return { who: 'Kiln', text: 'Everything it waited for is done.' }
      if (entry.to === 'waiting' || entry.to === 'rejected' || entry.to === 'queued') return undefined
      // A failed stage has its own line. A failure outside any stage has only this one.
      const reason = entry.reason ? ` ${entry.reason}` : ''
      return { who: 'Kiln', text: `${stateLabel(entry.to)}.${reason}` }
    }
  }
}

const SHORT = 200

/** The start of what someone wrote, on one line. The whole of it is on GitHub. */
export function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > SHORT ? `${line.slice(0, SHORT).trimEnd()}…` : line
}

/** Such as `2 checks failed: lint, test. 5 passed.` */
export function pullRequestChecksLabel(checks: PullRequestCheck[]): string {
  const failed = checks.filter(({ result }) => result === 'failed')
  const passed = checks.filter(({ result }) => result === 'passed').length
  if (checks.length === 0) return 'GitHub ran no checks.'
  if (failed.length === 0 && passed === 0) return 'Every check was skipped.'
  if (failed.length === 0) return passed === 1 ? 'The check passed.' : `All ${passed} checks passed.`
  const names = failed.map(({ name, alsoOnMain }) => (alsoOnMain ? `${name} (on the main branch too)` : name)).join(', ')
  return `${failed.length === 1 ? '1 check' : `${failed.length} checks`} failed: ${names}.${passed > 0 ? ` ${passed} passed.` : ''}`
}

export const roundsLabel = (rounds: number) => (rounds === 1 ? '1 more round' : `${rounds} more rounds`)

/** What the page calls one kind of work from a source. */
export const kindLabel = ({ automation, title }: SourceStatus) => (automation ? nameLabel(automation.name) : title)

/** Work that no automation found, by where it came from. */
const SOURCES: Record<string, string> = { manual: 'Added by you', markdown: 'Markdown files', github: 'GitHub issues', review: 'Review requests', update: 'Dependency updates', suggestion: 'From your lists' }

export const commentsLabel = (count: number) => (count === 0 ? 'no comments on lines' : count === 1 ? '1 comment' : `${count} comments`)

/** What is new on the pull request that you are about to answer. */
export function pullNewsLabel({ commits, ended }: PullNews): { title: string; text: string } {
  if (ended) return { title: `The pull request was ${ended}`, text: 'Nothing can be posted any more. The task ends by itself in a moment.' }
  const title = commits === undefined ? 'The pull request was rewritten while you read' : commits === 1 ? '1 new commit came in while you read' : `${commits} new commits came in while you read`
  return { title, text: 'These comments are about the code before that. Look again has Kiln read the newest code. You can also post them as they are.' }
}

/** Its items are pull requests of others, so Kiln never sends a status back. */
export const readsPulls = (source: string) => source === 'review' || source === 'update'

/** What one item of a source is called. */
export const itemsLabel = (source: string, count: number) => `${count} ${readsPulls(source) ? 'pull request' : 'issue'}${count === 1 ? '' : 's'}`

export const kindOf = ({ source, automation }: Pick<Task, 'source' | 'automation'>) => ({ key: kindKey(source, automation), label: automation ? nameLabel(automation) : (SOURCES[source] ?? nameLabel(source)) })

/** The Tasks page with only this kind of work. */
export const kindHref = (source: string, automation?: string) => `/?${new URLSearchParams({ kind: kindKey(source, automation) })}`

/** What a source's daily limit means right now. */
export function limitLabel({ addedToday, newTasksPerDay, held, nextAt }: SourceStatus, now: Date): string {
  if (!nextAt) return `Kiln can take in ${newTasksPerDay - addedToday} more now.`
  return `Limit reached. The next one can come in ${soonLabel(nextAt, now)}.${held > 0 ? ` ${held} more ${held === 1 ? 'is' : 'are'} waiting.` : ''}`
}

export const hasProblem = ({ down, problems, updates }: SourceStatus) =>
  Boolean(down || problems.length > 0 || updates?.down || updates?.problems.length)

/** "started, needs you and done" */
export const listLabel = (words: readonly string[]) => words.join(', ').replace(/, ([^,]*)$/, ' and $1')
