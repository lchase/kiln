import { existsSync, readFileSync, statSync } from 'node:fs'
import type { PlanLimit, PlanLimits, PlanPause, PlanWindow } from '../task.js'

/** How long Kiln waits when Claude Code doesn't say when the limit resets. */
const UNKNOWN_WAIT_MS = 15 * 60_000
/** Reset times this close together are the same one. */
const SAME_RESET_MS = 60_000

/** What Claude Code calls each limit. */
const NAMES: Record<string, PlanLimit> = {
  five_hour: '5-hour',
  seven_day: 'weekly',
  seven_day_opus: 'weekly Opus',
  seven_day_sonnet: 'weekly Sonnet',
}

/** What one session says about the limits of your Claude plan. `hit` when it ended on one. */
export interface SessionLimits {
  windows: PlanWindow[]
  hit?: PlanPause
}

interface Reported {
  utilization?: number
  /** In seconds. */
  resetsAt?: number
}

interface LimitInfo extends Reported {
  status?: string
  rateLimitType?: string
  unifiedWindows?: Record<string, Reported>
}

interface SessionMessage {
  type?: string
  rate_limit_info?: LimitInfo
  error?: string
  message?: { content?: { type?: string; text?: string }[] }
}

/** Reads the limits from yak's record of a session, which has one message from Claude Code per line. With an API key it never mentions any. */
export function readLimits(file: string): SessionLimits {
  if (!existsSync(file)) return { windows: [] }
  let limits: PlanLimits = { windows: [] }
  /** Set while the last thing that Claude said is that a limit is used up. */
  let hit: { limit?: PlanLimit; resetsAt?: number } | undefined
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    // Most lines are long and about something else.
    if (!line.includes('rate_limit')) continue
    let entry: SessionMessage
    try {
      entry = JSON.parse(line) as SessionMessage
    } catch {
      // Still being written, or cut off.
      continue
    }
    const info = entry.type === 'rate_limit_event' ? entry.rate_limit_info : undefined
    if (info) {
      limits = mergeLimits(limits, windowsIn(info))
      hit = info.status === 'rejected' ? { limit: NAMES[info.rateLimitType ?? ''], resetsAt: info.resetsAt } : undefined
    } else if (entry.type === 'assistant' && entry.error === 'rate_limit' && saysPlanLimit(entry)) hit ??= {}
  }
  if (!hit) return { windows: limits.windows }
  // Counted from when it happened, because Kiln may only look much later.
  const at = statSync(file).mtimeMs
  const resetsAt = (hit.resetsAt ?? 0) * 1000
  return { windows: limits.windows, hit: { limit: hit.limit, until: new Date(resetsAt > at ? resetsAt : at + UNKNOWN_WAIT_MS).toISOString() } }
}

/** Too many requests with an API key give the same error, but without these words. */
const saysPlanLimit = ({ message }: SessionMessage) =>
  message?.content?.some(({ text }) => text !== undefined && /^You've (hit|reached) your (?!.*\bspend\b).*\blimit\b/.test(text)) ?? false

function windowsIn({ unifiedWindows, rateLimitType, utilization, resetsAt }: LimitInfo): PlanWindow[] {
  // Older versions of Claude Code only tell about the one that is closest to its end.
  const reported = unifiedWindows ?? { [rateLimitType ?? '']: { utilization, resetsAt } }
  return Object.entries(reported).flatMap(([name, { utilization: used, resetsAt: at }]) => {
    const limit = NAMES[name]
    return limit && used !== undefined && at !== undefined ? [{ limit, used, resetsAt: new Date(at * 1000).toISOString() }] : []
  })
}

/** Adds what another session saw, which can be older or newer than what is known. */
export function mergeLimits(known: PlanLimits, windows: PlanWindow[], hit?: PlanPause): PlanLimits {
  const merged = new Map(known.windows.map((window) => [window.limit, window]))
  for (const window of windows) {
    const before = merged.get(window.limit)
    const later = before ? Date.parse(window.resetsAt) - Date.parse(before.resetsAt) : Infinity
    // Until it resets, a limit only fills up.
    if (later > SAME_RESET_MS || (!!before && Math.abs(later) <= SAME_RESET_MS && window.used > before.used)) merged.set(window.limit, window)
  }
  const pause = hit && known.pause ? (hit.until > known.pause.until ? hit : known.pause) : (hit ?? known.pause)
  return { windows: [...merged.values()], ...(pause ? { pause } : {}) }
}

/** Without what has been reset since. */
export function limitsAt({ windows, pause }: PlanLimits, now: Date): PlanLimits {
  const isAhead = (iso: string) => Date.parse(iso) > now.getTime()
  return { windows: windows.filter(({ resetsAt }) => isAhead(resetsAt)), ...(pause && isAhead(pause.until) ? { pause } : {}) }
}

/** Why a task that already started doesn't go on for now. */
export const pausedReason = ({ limit }: PlanPause): string =>
  `Claude's ${limit ? `${limit} limit` : 'usage limit'} was reached. The task goes on by itself after the reset, and keeps every stage that is finished.`
