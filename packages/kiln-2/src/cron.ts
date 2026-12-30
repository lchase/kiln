// When a schedule is due. Its times are those of a clock on the wall in one time zone, also when that clock changes.
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
/** February 29 can be 8 years away. */
const MOST_DAYS = 8 * 366 + 1

const NAMED: Record<string, string> = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
}

const FIELDS = [
  { name: 'minute', min: 0, max: 59, names: [] },
  { name: 'hour', min: 0, max: 23, names: [] },
  { name: 'day of the month', min: 1, max: 31, names: [] },
  { name: 'month', min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
  // Sunday is 0 and 7.
  { name: 'day of the week', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
]

export class Schedule {
  readonly timeZone: string
  readonly #minutes: number[]
  readonly #hours: number[]
  readonly #isDay: (day: Date) => boolean
  /** With `*` for the hour, it counts real time. Otherwise each time comes once a day. */
  readonly #isEveryHour: boolean
  readonly #clock: Intl.DateTimeFormat

  /** Throws when the text is no schedule, or never comes. */
  constructor(cron: string, timeZone: string) {
    const text = cron.trim()
    if (text.startsWith('@every')) throw new Error('Kiln can\'t use "@every" yet. Use five fields, such as "0 */2 * * *" for every two hours')
    const fields = (NAMED[text] ?? text).split(/\s+/)
    if (fields.length !== FIELDS.length) throw new Error('must have five fields: minute, hour, day of the month, month and day of the week')
    const [minutes, hours, days, months, weekdays] = fields.map((field, index) => valuesIn(field, FIELDS[index]!)) as [number[], number[], number[], number[], number[]]
    // As cron does it: with both, either is enough.
    const isAnyDay = fields[2]!.startsWith('*')
    const isAnyWeekday = fields[4]!.startsWith('*')
    this.timeZone = timeZone
    this.#minutes = minutes
    this.#hours = hours
    this.#isEveryHour = fields[1]!.startsWith('*')
    this.#isDay = (day) => {
      const onDay = days.includes(day.getUTCDate())
      const onWeekday = weekdays.some((weekday) => weekday % 7 === day.getUTCDay())
      return months.includes(day.getUTCMonth() + 1) && (isAnyDay || isAnyWeekday ? onDay && onWeekday : onDay || onWeekday)
    }
    this.#clock = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    if (!this.next(new Date())) throw new Error('never comes, because no month has such a day')
  }

  /** The first time after this one. */
  next(after: Date): Date | undefined {
    for (let day = -1; day <= MOST_DAYS; day += 1) {
      const found = this.#timesOn(this.#dayAt(after, day)).find((time) => time > after.getTime())
      if (found !== undefined) return new Date(found)
    }
    return undefined
  }

  /** The last time that has come by `now`, if that was after `after`. */
  last(after: Date, now: Date): Date | undefined {
    for (let day = 1; day >= -MOST_DAYS; day -= 1) {
      const date = this.#dayAt(now, day)
      if (date.getTime() + 2 * DAY_MS < after.getTime()) return undefined
      const found = this.#timesOn(date).findLast((time) => time <= now.getTime())
      if (found !== undefined) return found > after.getTime() ? new Date(found) : undefined
    }
    return undefined
  }

  /** What the clock on the wall shows, written as if it were UTC. */
  #wall(at: number): number {
    const part = Object.fromEntries(this.#clock.formatToParts(at).map(({ type, value }) => [type, Number(value)]))
    return Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute)
  }

  #dayAt(at: Date, days: number): Date {
    const wall = new Date(this.#wall(at.getTime()))
    return new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + days))
  }

  /** In order. */
  #timesOn(day: Date): number[] {
    if (!this.#isDay(day)) return []
    const offsetAt = (at: number) => this.#wall(at) - at
    // No zone is further from UTC than 14 hours, and none changes its clock twice within these days.
    const before = offsetAt(day.getTime() - 15 * HOUR_MS)
    const after = offsetAt(day.getTime() + DAY_MS + 15 * HOUR_MS)
    const times = this.#hours.flatMap((hour) =>
      this.#minutes.flatMap((minute) => {
        const wall = day.getTime() + hour * HOUR_MS + minute * 60_000
        if (before === after) return [wall - before]
        const real = [...new Set([wall - before, wall - after])].filter((time) => this.#wall(time) === wall).sort((a, b) => a - b)
        if (this.#isEveryHour) return real
        // The clock can skip this time. It then comes as long after midnight as on other days. A time that comes twice counts once.
        return [real[0] ?? wall - before]
      }),
    )
    return [...new Set(times)].sort((a, b) => a - b)
  }
}

function valuesIn(field: string, { name, min, max, names }: (typeof FIELDS)[number]): number[] {
  const wrong = () => new Error(`"${field}" isn't right for the ${name}. Use numbers from ${min} to ${max}, such as ${min}, ${min}-${min + 2}, ${min},${min + 2} or */2`)
  const read = (text: string) => {
    const named = names.indexOf(text.toLowerCase())
    // The names of months begin at 1.
    const value = named >= 0 ? named + min : /^\d+$/.test(text) ? Number(text) : NaN
    if (!(value >= min && value <= max)) throw wrong()
    return value
  }
  const values = field.split(',').flatMap((part) => {
    const [range = '', step, more] = part.split('/')
    if (more !== undefined || (step !== undefined && !/^[1-9]\d*$/.test(step))) throw wrong()
    const [first = '', last, rest] = range.split('-')
    if (rest !== undefined) throw wrong()
    const from = range === '*' ? min : read(first)
    const to = range === '*' ? max : last !== undefined ? read(last) : step !== undefined ? max : from
    if (from > to) throw wrong()
    return Array.from({ length: Math.floor((to - from) / Number(step ?? 1)) + 1 }, (_, index) => from + index * Number(step ?? 1))
  })
  return [...new Set(values)].sort((a, b) => a - b)
}

/** Whether this computer knows the time zone. */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name })
    return true
  } catch {
    return false
  }
}
