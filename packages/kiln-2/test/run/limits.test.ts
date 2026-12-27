import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { limitsAt, mergeLimits, readLimits } from '../../src/run/limits.js'
import type { PlanWindow } from '../../src/task.js'
import { setup, until } from './setup.js'

/** A time that a file can have, in seconds. */
const HIT_AT = 1_790_000_000
const iso = (seconds: number) => new Date(seconds * 1000).toISOString()

describe('readLimits', () => {
  const read = (...lines: (object | string)[]) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-limits-')), 'work.jsonl')
    writeFileSync(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n'))
    utimesSync(file, HIT_AT, HIT_AT)
    return readLimits(file)
  }
  const event = (info: object) => ({ type: 'rate_limit_event', rate_limit_info: info })
  const refused = (text: string) => ({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text }] } })
  const windows = { five_hour: { utilization: 0.42, resetsAt: HIT_AT + 3600 }, seven_day: { utilization: 0.26, resetsAt: HIT_AT + 90_000 }, something_new: { utilization: 1, resetsAt: HIT_AT } }

  it('takes how full each limit is, and leaves out one that it does not know', () => {
    expect(read(event({ status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: windows }), '{"type":"rate_limit')).toEqual({
      windows: [{ limit: '5-hour', used: 0.42, resetsAt: iso(HIT_AT + 3600) }, { limit: 'weekly', used: 0.26, resetsAt: iso(HIT_AT + 90_000) }],
    })
    expect(read(event({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.8, resetsAt: HIT_AT + 60 })).windows).toEqual([{ limit: 'weekly', used: 0.8, resetsAt: iso(HIT_AT + 60) }])
    expect(read(event({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: HIT_AT + 60 }))).toEqual({ windows: [] })
  })

  it('sees which limit was hit and until when, unless the agent got past it', () => {
    const hit = event({ status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt: HIT_AT + 3600 })
    expect(read(hit, refused("You've hit your Opus limit · resets 9pm")).hit).toEqual({ limit: 'weekly Opus', until: iso(HIT_AT + 3600) })
    expect(read(hit, event({ status: 'allowed', rateLimitType: 'five_hour' })).hit).toBeUndefined()
  })

  it('tries again after a while when the reset time is missing or over', () => {
    const soon = iso(HIT_AT + 15 * 60)
    expect(read(refused("You've hit your session limit")).hit).toEqual({ until: soon })
    expect(read(event({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: HIT_AT - 5 })).hit).toEqual({ limit: '5-hour', until: soon })
  })

  it('takes no other refusal for a limit of the plan', () => {
    expect(read(refused("API Error: Request rejected (429)"))).toEqual({ windows: [] })
    expect(read(refused("You've hit your monthly spend limit"))).toEqual({ windows: [] })
    expect(readLimits('/nowhere/work.jsonl')).toEqual({ windows: [] })
  })
})

it('keeps the newest of what several agents saw, in any order', () => {
  const at = (used: number, reset: number): PlanWindow => ({ limit: '5-hour', used, resetsAt: iso(HIT_AT + reset) })
  const merge = (...seen: PlanWindow[]) => seen.reduce((known, window) => mergeLimits(known, [window]), { windows: [] as PlanWindow[] }).windows
  expect(merge(at(0.5, 0), at(0.4, 1))).toEqual([at(0.5, 0)])
  expect(merge(at(0.4, 1), at(0.5, 0))).toEqual([at(0.5, 0)])
  expect(merge(at(0.9, 0), at(0.1, 18_000))).toEqual([at(0.1, 18_000)])
  expect(merge(at(0.1, 18_000), at(0.9, 0))).toEqual([at(0.1, 18_000)])

  const [short, long] = [{ limit: '5-hour' as const, until: iso(HIT_AT) }, { limit: 'weekly' as const, until: iso(HIT_AT + 9) }]
  expect(mergeLimits(mergeLimits({ windows: [] }, [], long), [], short).pause).toEqual(long)
  const known = { windows: [at(1, 0)], pause: short }
  expect(limitsAt(known, new Date((HIT_AT - 1) * 1000))).toEqual(known)
  expect(limitsAt(known, new Date(HIT_AT * 1000))).toEqual({ windows: [] })
})

describe('TaskRunner and the limits of your Claude plan', () => {
  const kilns: ReturnType<typeof setup>[] = []
  afterEach(async () => {
    for (const { runner, store } of kilns.splice(0)) {
      runner.close()
      await runner.idle()
      store.close()
    }
  })
  const limited = () => {
    const planFile = path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-plan-')), 'plan.json')
    const k = setup({}, { command: [process.execPath, path.join(import.meta.dirname, 'limited-yak.mjs'), planFile], checkEveryMs: 50 })
    kilns.push(k)
    const inSeconds = (seconds: number) => Math.ceil(Date.now() / 1000) + seconds
    return {
      ...k,
      planIs: (used: number, seconds: number) => {
        const resetsAt = inSeconds(seconds)
        writeFileSync(planFile, JSON.stringify({ used, resetsAt }))
        return iso(resetsAt)
      },
      withApiKey: () => rmSync(planFile, { force: true }),
      typesOf: (id: number) => k.store.history(id).flatMap((entry) => ('visit' in entry && entry.visit ? [`${entry.type} ${entry.visit}`] : [])),
      promptOf: (id: number, visit: number) => {
        const dir = path.join(k.home, 'tasks', String(id), 'visits')
        const started = k.store.history(id).filter((entry) => entry.type === 'visit.started')[visit]
        return readFileSync(path.join(dir, readdirSync(dir).find((file) => started?.type === 'visit.started' && file.startsWith(started.runId))!), 'utf8')
      },
    }
  }

  it('pauses at the stage that hit one, and starts nothing new', async () => {
    const k = limited()
    k.planIs(0.4, 3600)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.runner.planLimits()).toMatchObject({ windows: [{ limit: '5-hour', used: 0.4 }, { limit: 'weekly', used: 0.26 }] })
    expect(k.runner.planLimits().pause).toBeUndefined()

    const until = k.planIs(1, 3600)
    k.runner.answer(id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'me' })
    await k.runner.idle()
    expect(k.runner.planLimits().pause).toEqual({ limit: '5-hour', until })
    expect(k.store.get(id)).toMatchObject({ state: 'queued', reason: expect.stringContaining("Claude's 5-hour limit was reached") })
    expect(k.typesOf(id).slice(-2)).toEqual(['visit.started build#1', 'visit.paused build#1'])
    expect(k.store.history(id).findLast((entry) => entry.type === 'visit.paused')).toMatchObject({ limit: '5-hour', until })

    const other = k.add('Another one')
    k.runner.wake()
    await k.runner.idle()
    expect(k.typesOf(other)).toEqual([])
    expect(k.typesOf(id).at(-1)).toBe('visit.paused build#1')
  })

  it('goes on by itself after the reset, also when Kiln was restarted, and keeps what was done', async () => {
    const k = limited()
    k.withoutApproval()
    k.planIs(1, 2)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.typesOf(id)).toEqual(['visit.started plan#1', 'visit.paused plan#1'])
    k.runner.close()

    const again = k.newRunner()
    again.start()
    try {
      expect(again.planLimits().pause?.limit).toBe('5-hour')
      expect(k.store.get(id)?.state).toBe('queued')
      k.planIs(0.1, 3600)
      await until(() => k.store.get(id)?.state === 'done')
      expect(k.typesOf(id)).toEqual(['visit.started plan#1', 'visit.paused plan#1', 'visit.started plan#2', 'visit.finished plan#2', 'visit.started build#1', 'visit.finished build#1'])
      expect(k.promptOf(id, 1)).toContain('It was cut off halfway')
      expect(readFileSync(path.join(k.worktree(id), 'half.txt'), 'utf8')).toBe('half\n')
      expect(k.store.history(id).some((entry) => entry.type === 'state' && entry.to === 'failed')).toBe(false)
      expect(again.planLimits().pause).toBeUndefined()
    } finally {
      again.close()
      await again.idle()
    }
  })

  it('goes on at once when you say so', async () => {
    const k = limited()
    k.planIs(1, 3600)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    k.planIs(0, 3600)
    expect(k.runner.goOn()).toBe(true)
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('waiting')
    expect(k.runner.planLimits().windows).toMatchObject([{ limit: 'weekly' }, { limit: '5-hour', used: 0 }])
    expect(k.runner.goOn()).toBe(false)
  })

  it('still finishes a task that needs no agent any more', async () => {
    const k = limited()
    k.planIs(0.4, 3600)
    const id = k.add()
    k.runner.wake()
    await k.runner.idle()
    // The plan is the last thing that it does.
    k.store.record(id, { events: [{ type: 'visit.started', visit: 'build#1', runId: 'x' }, { type: 'visit.finished', visit: 'build#1', output: { text: 'built' } }] })
    k.store.savePlanLimits({ windows: [], pause: { limit: 'weekly', until: new Date(Date.now() + 3_600_000).toISOString() } })
    k.runner.answer(id, { approval: 'plan#1/plan_ok', answer: 'approve', by: 'me' })
    await k.runner.idle()
    expect(k.store.get(id)?.state).toBe('done')
  })

  it('knows nothing of limits with an API key, also after a switch to one', async () => {
    const k = limited()
    k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.runner.planLimits()).toEqual({ windows: [] })

    k.planIs(0.4, 3600)
    k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.runner.planLimits().windows).toHaveLength(2)
    k.withApiKey()
    k.add()
    k.runner.wake()
    await k.runner.idle()
    expect(k.runner.planLimits()).toEqual({ windows: [] })
  })
})
