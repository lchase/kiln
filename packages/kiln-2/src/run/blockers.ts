import type { Blocker } from '../sources/source.js'
import type { TaskChange } from '../store.js'
import { isFinal, keyLabel, type HistoryEntry, type PullRequestOutcome, type Task, type WaitsFor } from '../task.js'

/** The task for a key, if Kiln ever had one. */
type FindTask = (key: string) => Task | undefined

/** `missing`: the keys whose release isn't out yet. `doneOutside`: work without a task that is known to be done. */
export interface ReleaseWait {
  missing: string[]
  doneOutside?: string[]
}

type LeftBlocker = Blocker & { needsRelease?: true }

/** What is left of what a task waits for. Kiln's own task says more than the source, where an issue can be closed before
 * the code is merged. But when that task came to nothing, the work can still have been done some other way. */
function whatIsLeft(blockers: Blocker[], find: FindTask, { missing, doneOutside = [] }: ReleaseWait): LeftBlocker[] {
  return blockers.flatMap(({ key, state }): LeftBlocker[] => {
    const task = find(key)
    if (task && !isFinal(task.state)) return [{ key, state: 'open' }]
    if (task?.state === 'done' || state === 'done' || (!task && doneOutside.includes(key))) return missing.includes(key) ? [{ key, state: 'open', needsRelease: true }] : []
    return [{ key, state: task ? 'dropped' : state }]
  })
}

/** Whether the task can start. `blockers` have their keys as tasks do, such as `github:owner/repo#12`. */
export function lookAtBlockers(blockers: Blocker[], find: FindTask, releases: ReleaseWait = { missing: [] }): TaskChange {
  const left = whatIsLeft(blockers, find, releases)
  const blockedBy = left.map(({ key }) => key)
  const lost = left.find(({ state }) => state !== 'open')
  if (lost) return { state: 'stuck', blockedBy, reason: whyLost(lost, find(lost.key)) }
  return left.length > 0 ? { state: 'blocked', blockedBy, reason: `It waits for ${listOf(left.map(({ key, needsRelease }) => `${needsRelease ? 'the release of ' : ''}${keyLabel(key)}`))}` } : { state: 'queued', blockedBy }
}

function whyLost({ key, state }: Blocker, task: Task | undefined): string {
  const name = keyLabel(key)
  if (state === 'missing') return `It waits for ${name}, which can't be found any more`
  if (!task) return `It waits for ${name}, which was closed without being done`
  return `It waits for ${name}, whose task was ${task.state}${task.reason ? `: ${task.reason}` : ''}`
}

/** It hasn't started, and what it waits for won't come by itself. */
export const isHeldUp = ({ state, factoryVersion, blockedBy }: Task): boolean => state === 'stuck' && factoryVersion === undefined && blockedBy.length > 0

export function waitsFor({ state, blockedBy, factoryVersion }: Task, find: FindTask, missingReleases: string[] = []): WaitsFor[] | undefined {
  if ((state !== 'blocked' && state !== 'stuck') || factoryVersion !== undefined || blockedBy.length === 0) return undefined
  return blockedBy.map((key) => {
    const task = find(key)
    return { name: keyLabel(key), ...(task && { task: { id: task.id, title: task.title, state: task.state } }), ...(missingReleases.includes(key) ? { needsRelease: true as const } : {}) }
  })
}

/** The first round trip that leads on from `start`, such as `a, b, a`. `next` gives what each one waits for. */
export function findLoop(start: string, next: Map<string, string[]>): string[] | undefined {
  const cleared = new Set<string>()
  const walk = (key: string, path: string[]): string[] | undefined => {
    const at = path.indexOf(key)
    if (at >= 0) return [...path.slice(at), key]
    if (cleared.has(key)) return undefined
    for (const other of next.get(key) ?? []) {
      const loop = walk(other, [...path, key])
      if (loop) return loop
    }
    cleared.add(key)
    return undefined
  }
  return walk(start, [])
}

export const loopLabel = (loop: string[]) => `These wait for each other, so none of them can start: ${loop.map(keyLabel).join(' → ')}`

const listOf = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(''))

/** What it took to get a pull request to its end, which is now. */
export function outcomeOf(history: HistoryEntry[], now = Date.now()): PullRequestOutcome {
  const since = (type: HistoryEntry['type']) => {
    const at = history.find((entry) => entry.type === type)?.at
    return at === undefined ? 0 : now - Date.parse(at)
  }
  let workMs = 0
  let tokens = 0
  let usd: number | undefined
  for (const entry of history) {
    if ('usage' in entry && entry.usage) {
      tokens += entry.usage.tokens
      if (entry.usage.usd !== undefined) usd = (usd ?? 0) + entry.usage.usd
    }
    if (entry.type !== 'visit.started') continue
    const ended = history.find((other) => ENDS.has(other.type) && 'visit' in other && other.visit === entry.visit)
    if (ended) workMs += Date.parse(ended.at) - Date.parse(entry.at)
  }
  return { rounds: history.filter(({ type }) => type === 'round.started').length, usage: { tokens, ...(usd !== undefined ? { usd } : {}) }, workMs, openMs: since('pull_request.opened'), totalMs: since('added') }
}

const ENDS: ReadonlySet<HistoryEntry['type']> = new Set(['visit.finished', 'visit.failed', 'visit.refused', 'visit.paused', 'question.asked'])
