import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Intake } from '../../src/sources/intake.js'
import { REPO, setup } from '../run/setup.js'

describe('schedules', () => {
  let k: ReturnType<typeof setup>
  let intake: Intake
  let now: Date

  const schedule = (cron: string, { more = '', zone = 'America/Denver' } = {}) => {
    const dir = path.join(k.factoryDir, 'automations', 'weekly-report')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'automation.md'), `---\ntriggers:\n  - { provider: schedule, event: cron_fired, schedule: { cron: "${cron}" } }\nx-kiln: { timeZone: ${zone} }\n${more}\n---\nWrite the report.\n`)
  }
  /** As after a restart: only the database is kept. */
  const restart = () => {
    intake?.close()
    intake = new Intake({ store: k.store, runner: k.runner, sources: [], now: () => now })
  }
  const lookAt = async (time: string) => {
    now = new Date(time)
    await intake.check()
  }
  const keys = () => k.store.list().map(({ dedupeKey }) => dedupeKey).sort()
  const due = (time: string) => `schedule:weekly-report:${REPO}:${time}`
  const end = () => k.store.list().forEach(({ id }) => k.store.record(id, { state: 'done' }))
  const status = () => intake.status()[0]!

  beforeEach(() => {
    k = setup({ build: ['Built it.'], plan: [{ steps: ['Do it'] }] })
    // Nothing starts before a test says so.
    vi.spyOn(k.runner, 'wake').mockImplementation(() => {})
    schedule('0 7 * * *')
    restart()
  })
  afterEach(() => {
    intake.close()
    k.runner.close()
    k.store.close()
  })

  it('start work when it is time, with the text below the settings', async () => {
    await lookAt('2026-12-29T13:59:30Z')
    // One that is new doesn't catch up on what came before it.
    expect(keys()).toEqual([])
    expect(status()).toMatchObject({ name: 'schedule', automation: { name: 'weekly-report' }, schedule: { next: '2026-12-29T14:00:00.000Z' }, ready: 'Starts at set times: 0 7 * * *, in the time zone America/Denver' })
    await lookAt('2026-12-29T14:00:10Z')
    expect(k.store.list().map(({ id }) => k.store.get(id))).toMatchObject([{ source: 'schedule', dedupeKey: due('2026-12-29T14:00:00.000Z'), title: 'Weekly report', text: 'Write the report.', repo: REPO, automation: 'weekly-report', state: 'queued' }])
    expect(k.runner.wake).toHaveBeenCalledTimes(1)
    expect(status()).toMatchObject({ addedToday: 1, schedule: { next: '2026-12-30T14:00:00.000Z' }, skipped: [] })
  })

  it('tell their agents the text once, as the task', async () => {
    await lookAt('2026-12-29T13:00:00Z')
    await lookAt('2026-12-29T14:00:00Z')
    vi.mocked(k.runner.wake).mockRestore()
    k.runner.wake()
    await k.runner.idle()
    const { id } = k.store.list()[0]!
    const visits = path.join(k.home, 'tasks', String(id), 'visits')
    const prompt = readFileSync(path.join(visits, readdirSync(visits).find((name) => name.endsWith('.json'))!), 'utf8')
    expect(prompt).toContain('## The task: Weekly report')
    expect(prompt.split('Write the report.')).toHaveLength(2)
  })

  it('run once when the computer was off for days, and never twice after a restart', async () => {
    await lookAt('2026-12-20T00:00:00Z')
    restart()
    await lookAt('2026-12-29T22:00:00Z')
    expect(keys()).toEqual([due('2026-12-29T14:00:00.000Z')])
    end()
    for (const time of ['2026-12-29T22:00:20Z', '2026-12-30T13:59:59Z']) {
      restart()
      await lookAt(time)
    }
    expect(keys()).toHaveLength(1)
    await lookAt('2026-12-30T14:00:00Z')
    expect(keys()).toHaveLength(2)
  })

  it('save the task and that it was due together', async () => {
    await lookAt('2026-12-29T13:00:00Z')
    const insert = vi.spyOn(k.store as unknown as { insert(): void }, 'insert').mockImplementationOnce(() => { throw new Error('disk full') })
    await lookAt('2026-12-29T14:00:10Z')
    expect(status().down).toBe('disk full')
    insert.mockRestore()
    restart()
    await lookAt('2026-12-29T14:05:00Z')
    expect(keys()).toEqual([due('2026-12-29T14:00:00.000Z')])
  })

  it('wait while the last run is still going, and say so', async () => {
    await lookAt('2026-12-29T13:00:00Z')
    await lookAt('2026-12-29T14:00:00Z')
    const [task] = k.store.list()
    k.store.record(task!.id, { state: 'running' })
    await lookAt('2026-12-30T14:00:00Z')
    expect(keys()).toHaveLength(1)
    const skipped = [{ key: REPO, title: 'Weekly report', dueAt: '2026-12-30T14:00:00.000Z', reason: 'Its last run is still going', taskId: task!.id }]
    expect(status().skipped).toEqual(skipped)
    restart()
    expect(status().skipped).toEqual(skipped)
    // A time that was left out isn't made up for.
    end()
    await lookAt('2026-12-30T15:00:00Z')
    expect(keys()).toHaveLength(1)
    await lookAt('2026-12-31T14:00:00Z')
    expect(keys()).toHaveLength(2)
    expect(status().skipped).toEqual([])
  })

  it('run now when you ask, once at a time', async () => {
    await lookAt('2026-12-29T15:00:00Z')
    intake.runNow('weekly-report')
    expect(keys()).toEqual([expect.stringContaining(`${REPO}:now:`)])
    expect(status().addedToday).toBe(0)
    expect(() => intake.runNow('weekly-report')).toThrow('Its last run is still going')
    expect(() => intake.runNow('other')).toThrow('no such schedule')
    end()
    k.store.pauseKind('schedule/weekly-report', true)
    expect(() => intake.runNow('weekly-report')).toThrow('It is paused')
  })

  it('leave out what passes while they are paused, turned off or changed', async () => {
    await lookAt('2026-12-29T13:00:00Z')
    k.store.pauseKind('schedule/weekly-report', true)
    await lookAt('2026-12-29T14:30:00Z')
    expect(status().schedule).toEqual({})
    k.store.pauseKind('schedule/weekly-report', false)
    await lookAt('2026-12-29T14:31:00Z')
    schedule('0 7 * * *', { more: 'enabled: false' })
    await lookAt('2026-12-30T14:30:00Z')
    schedule('0 7 * * *')
    await lookAt('2026-12-30T14:31:00Z')
    schedule('0 6 * * *')
    await lookAt('2026-12-30T14:32:00Z')
    expect(keys()).toEqual([])
    await lookAt('2026-12-31T13:00:00Z')
    expect(keys()).toEqual([due('2026-12-31T13:00:00.000Z')])
  })

  it('make up for a time that passed while the factory had mistakes', async () => {
    await lookAt('2026-12-29T13:00:00Z')
    const factory = vi.spyOn(k.runner, 'factory').mockImplementation(() => { throw new Error('a mistake') })
    await lookAt('2026-12-29T14:00:00Z')
    expect(status().down).toBe('a mistake')
    factory.mockRestore()
    await lookAt('2026-12-29T14:10:00Z')
    expect(keys()).toHaveLength(1)
    expect(status().down).toBeUndefined()
  })

  it('stop at their limit, and say so', async () => {
    schedule('0 7 * * *')
    const dir = path.join(k.factoryDir, 'automations', 'weekly-report', 'automation.md')
    writeFileSync(dir, `---\ntriggers:\n  - { provider: schedule, event: cron_fired, schedule: { cron: "0 * * * *" } }\nx-kiln: { newTasksPerDay: 1 }\n---\nWrite the report.\n`)
    await lookAt('2026-12-29T13:30:00Z')
    await lookAt('2026-12-29T14:00:00Z')
    end()
    await lookAt('2026-12-29T15:00:00Z')
    expect(keys()).toHaveLength(1)
    expect(status().skipped).toMatchObject([{ reason: 'It has reached its limit of 1 in 24 hours' }])
  })
})
