import { describe, expect, it } from 'vitest'
import { Schedule } from '../src/cron.js'

const next = (cron: string, after: string, zone = 'America/Denver', count = 1) => {
  const schedule = new Schedule(cron, zone)
  const found: string[] = []
  for (let at = new Date(after); found.length < count; ) {
    at = schedule.next(at)!
    found.push(at.toISOString().slice(0, 16))
  }
  return found
}

describe('a schedule', () => {
  it.each([
    ['each Monday at 7:00', '0 7 * * 1', '2026-12-29T22:00:00Z', ['2027-01-04T14:00']],
    ['by name', '30 6 * JAN,mar Mon-Fri', '2026-12-29T22:00:00Z', ['2027-01-01T13:30', '2027-01-04T13:30']],
    ['every quarter of an hour', '*/15 9-10 * * *', '2026-12-29T17:20:00Z', ['2026-12-29T17:30', '2026-12-29T17:45', '2026-12-30T16:00']],
    ['on the 15th and on Fridays', '0 0 15 * 5', '2027-01-08T08:00:00Z', ['2027-01-15T07:00', '2027-01-22T07:00']],
    ['on Sunday, written as 7', '0 0 * * 7', '2027-01-01T00:00:00Z', ['2027-01-03T07:00']],
    ['on February 29', '0 12 29 2 *', '2026-01-01T00:00:00Z', ['2028-02-29T19:00']],
    ['with a name of the spec', '@monthly', '2026-12-29T00:00:00Z', ['2027-01-01T07:00']],
  ])('comes %s', (_, cron, after, expected) => {
    expect(next(cron, after, 'America/Denver', expected.length)).toEqual(expected)
  })

  it('keeps its time on the wall when the clocks change', () => {
    expect(next('0 7 * * *', '2026-03-07T15:00:00Z', 'America/Denver', 2)).toEqual(['2026-03-08T13:00', '2026-03-09T13:00'])
    expect(next('0 7 * * *', '2026-10-31T14:00:00Z', 'America/Denver', 2)).toEqual(['2026-11-01T14:00', '2026-11-02T14:00'])
  })

  it('comes once on a day that skips its time or has it twice', () => {
    expect(next('30 2 * * *', '2026-03-07T10:00:00Z', 'America/Denver', 2)).toEqual(['2026-03-08T09:30', '2026-03-09T08:30'])
    expect(next('30 1 * * *', '2026-10-31T08:00:00Z', 'America/Denver', 2)).toEqual(['2026-11-01T07:30', '2026-11-02T08:30'])
  })

  it('goes on every hour when the clocks change', () => {
    expect(next('0 * * * *', '2026-03-08T07:30:00Z', 'America/Denver', 3)).toEqual(['2026-03-08T08:00', '2026-03-08T09:00', '2026-03-08T10:00'])
    expect(next('0 * * * *', '2026-11-01T06:30:00Z', 'America/Denver', 3)).toEqual(['2026-11-01T07:00', '2026-11-01T08:00', '2026-11-01T09:00'])
  })

  it('works in zones far from UTC', () => {
    expect(next('0 0 * * *', '2026-12-29T09:00:00Z', 'Pacific/Kiritimati')).toEqual(['2026-12-29T10:00'])
    expect(next('0 23 * * *', '2026-12-29T09:00:00Z', 'Pacific/Pago_Pago')).toEqual(['2026-12-29T10:00'])
  })

  it('knows the last time that was missed, and only that', () => {
    const schedule = new Schedule('0 7 * * *', 'America/Denver')
    const last = (after: string, now: string) => schedule.last(new Date(after), new Date(now))?.toISOString()
    expect(last('2026-12-20T00:00:00Z', '2026-12-29T22:00:00Z')).toBe('2026-12-29T14:00:00.000Z')
    expect(last('2026-12-29T14:00:00Z', '2026-12-29T22:00:00Z')).toBeUndefined()
    expect(last('2026-12-29T13:59:59Z', '2026-12-29T14:00:00Z')).toBe('2026-12-29T14:00:00.000Z')
    expect(last('2026-12-30T00:00:00Z', '2026-12-29T22:00:00Z')).toBeUndefined()
  })

  it.each([
    ['0 7 * *', /five fields/], ['60 7 * * *', /right for the minute/], ['0 7 * * mo', /right for the day of the week/], ['0 7-5 * * *', /right for the hour/], ['*/0 * * * *', /right for the minute/],
    ['0 0 30 2 *', /never comes/], ['@every 1h', /can't use "@every" yet/], ['1-2-3 * * * *', /right for the minute/],
  ])('refuses %s', (cron, expected) => {
    expect(() => new Schedule(cron, 'UTC')).toThrow(expected)
  })
})
