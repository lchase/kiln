import { randomUUID } from 'node:crypto'
import { Schedule } from '../cron.js'
import type { Automation } from '../factory/types.js'
import type { TaskRunner } from '../run/runner.js'
import type { ScheduleState, SourceStatus, TaskStore } from '../store.js'
import { isFinal, kindKey, nameLabel, needsHelp, SCHEDULE, type NewTask, type SkippedItem } from '../task.js'
import { NEW_TASKS_PER_DAY } from './source.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** Nothing can be started now, for this reason. */
export class NotNowError extends Error {}

export interface SchedulesOptions {
  store: TaskStore
  runner: Pick<TaskRunner, 'factory' | 'factoryFor' | 'automations' | 'wake'>
  /** For tests. */
  now?: () => Date
}

/** Starts work at set times. The database has up to when each schedule was looked at. So a time that passed while Kiln was off counts when it is back, and none counts twice. */
export class Schedules {
  readonly #opts: SchedulesOptions
  /** Why the last look failed. */
  #down?: string
  #checkedAt?: string
  /** From the last factory without mistakes. */
  #kinds: Automation[] = []

  constructor(opts: SchedulesOptions) {
    this.#opts = opts
    this.#findKinds()
  }

  /** Starts what is due. Never throws. */
  check(): void {
    try {
      this.#findKinds()
      for (const automation of this.#kinds) this.#look(automation)
      this.#down = undefined
    } catch (err) {
      this.#down = messageOf(err)
    }
    this.#checkedAt = this.#now().toISOString()
  }

  status(): SourceStatus[] {
    const { store } = this.#opts
    const paused = store.pausedKinds()
    const saved = store.schedules()
    return this.#kinds.map((automation) => {
      const { name, enabled, stage, schedule: { cron, timeZone } = NEVER, newTasksPerDay = NEW_TASKS_PER_DAY } = automation
      const kind = kindKey(SCHEDULE, name)
      const pausedAt = paused.get(kind)
      const zone = zoneOf(timeZone)
      return {
        name: SCHEDULE, automation: { name, enabled, stage }, title: 'Schedule', ready: `Starts at set times: ${cron}, in the time zone ${zone}`,
        schedule: enabled && !pausedAt && !this.#down ? { next: new Schedule(cron, zone).next(this.#now())?.toISOString() } : {},
        pausedAt, newTasksPerDay, ...this.#today(automation), checkedAt: this.#checkedAt, down: this.#down, problems: [], held: 0, skipped: saved.get(kind)?.skipped ?? [],
      }
    })
  }

  /** Starts one now, whatever its times. Throws when it can't. */
  run(name: string): void {
    const { store, runner } = this.#opts
    this.#findKinds()
    const automation = this.#kinds.find((other) => other.name === name)
    if (!automation) throw new NotNowError('There is no such schedule any more')
    if (store.pausedKinds().has(kindKey(SCHEDULE, name))) throw new NotNowError('It is paused. Resume it first')
    const { tasks, skipped } = this.#tasksOf(automation, this.#now(), false)
    if (tasks.length === 0) throw new NotNowError(skipped[0]?.reason ?? 'The factory has no repository for it')
    for (const task of tasks) store.add(task)
    runner.wake()
  }

  #now(): Date {
    return this.#opts.now?.() ?? new Date()
  }

  #findKinds(): void {
    try {
      this.#kinds = this.#opts.runner.automations().filter(({ schedule }) => schedule)
    } catch {
      // With mistakes in the factory nothing starts, and a look says so.
    }
  }

  #look(automation: Automation): void {
    const { store, runner } = this.#opts
    const { name, enabled, schedule: { cron, timeZone } = NEVER } = automation
    const kind = kindKey(SCHEDULE, name)
    const now = this.#now()
    const saved = store.schedules().get(kind)
    const isSame = saved?.cron === cron && saved.timeZone === timeZone
    // While it is off or paused, its times just pass. A new one begins with its next time.
    if (!saved || !isSame || !enabled || store.pausedKinds().has(kind)) {
      const state: ScheduleState = { cron, timeZone, lookedAt: now.toISOString(), skipped: isSame ? (saved.skipped ?? []) : [] }
      if (!saved || !isSame || state.lookedAt > saved.lookedAt) store.saveSchedule(kind, state)
      return
    }
    const due = new Schedule(cron, zoneOf(timeZone)).last(new Date(saved.lookedAt), now)
    if (!due) return
    // Throws when the factory has mistakes, and then the time still counts later.
    const { tasks, skipped } = this.#tasksOf(automation, due, true)
    store.saveSchedule(kind, { cron, timeZone, lookedAt: now.toISOString(), skipped }, tasks)
    if (tasks.length > 0) runner.wake()
  }

  /** One for each repository, except where the last one is still going. */
  #tasksOf(automation: Automation, at: Date, isDue: boolean): { tasks: NewTask[]; skipped: SkippedItem[] } {
    const { store, runner } = this.#opts
    const { name, prompt, repositories } = automation
    const inFactory = runner.factory().repositories
    const { addedToday, newTasksPerDay = NEW_TASKS_PER_DAY } = { ...automation, ...this.#today(automation) }
    const open = store.list().filter((task) => task.source === SCHEDULE && task.automation === name && !isFinal(task.state))
    const tasks: NewTask[] = []
    const skipped: SkippedItem[] = []
    for (const repo of inFactory.filter((other) => repositories?.includes(other) ?? true)) {
      const last = open.find((task) => task.repo === repo)
      const skip = (reason: string) => skipped.push({ key: repo, title: nameLabel(name), dueAt: at.toISOString(), reason, taskId: last?.id })
      if (last) skip(last.state === 'waiting' || needsHelp(last.state) ? 'Its last run waits for you' : last.state === 'in_review' ? "The pull request of its last run isn't merged or closed yet" : 'Its last run is still going')
      else if (isDue && addedToday + tasks.length >= newTasksPerDay) skip(`It has reached its limit of ${newTasksPerDay} in 24 hours`)
      else {
        const dedupeKey = `${SCHEDULE}:${name}:${repo}:${isDue ? at.toISOString() : `now:${randomUUID()}`}`
        tasks.push({ source: SCHEDULE, dedupeKey, repo, title: nameLabel(name), text: prompt, workflow: runner.factoryFor(repo, name).name, automation: name })
      }
    }
    return { tasks, skipped }
  }

  #today({ name, newTasksPerDay = NEW_TASKS_PER_DAY }: Automation): Pick<SourceStatus, 'addedToday' | 'nextAt'> {
    const added = this.#opts.store.whenAdded(SCHEDULE, new Date(Date.now() - DAY_MS), name)
    const last = added.at(-newTasksPerDay)
    return { addedToday: added.length, nextAt: last && new Date(Date.parse(last) + DAY_MS).toISOString() }
  }
}

const NEVER = { cron: '@yearly', timeZone: 'UTC' }

/** `local` is the time zone of this computer, wherever it is now. */
const zoneOf = (timeZone: string) => (timeZone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : timeZone)
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))
