import type { Automation } from '../factory/types.js'
import { postedIn } from '../posted-review.js'
import type { TaskRunner } from '../run/runner.js'
import type { SkippedItem, SourceStatus, TaskStore } from '../store.js'
import { isFinal, kindKey, lastCommit, sinceAsked, type AddedFile, type Task } from '../task.js'
import { judgedIn } from '../update.js'
import { planOf } from '../run/plans.js'
import { takeInPlans } from './plan-intake.js'
import { Schedules } from './schedules.js'
import { StatusUpdates } from './status-updates.js'
import { isSameFinding } from './findings.js'
import { findLoop, loopLabel, lookAtBlockers } from '../run/blockers.js'
import { SourceDownError, type Blocker, type ReadyItem, type Source, type SourceItem } from './source.js'

/** A time is due at a full minute, so this starts it soon after. */
const SCHEDULES_EVERY_MS = 20_000
const DAY_MS = 24 * 60 * 60 * 1000
/** Looking at a skipped item takes a few questions, and sources limit how many Kiln may ask. */
const LOOK_AGAIN_MS = 5 * 60_000
/** Following a longer trail than this isn't worth the requests. */
const MOST_BLOCKERS = 50
const NEW_COMMITS = 'It has new commits, so Kiln starts again with those'

export interface SourceSetup {
  source: Source
  /** The most tasks it may add in any 24 hours. */
  newTasksPerDay: number
  /** The most tickets of a plan that starts without your approval. Without this, every plan asks. */
  startPlansUpTo?: number
  /** Set when an automation of the factory asks for this. */
  automation?: Automation
  /** What it leaves to other automations. */
  leftTo?: object[]
  /** Why nothing can come in, when that is known before asking the source. */
  mistake?: string
}

/** A source that the factory's automations can use. */
export interface AutomatedSource {
  name: string
  /** One for each automation that looks here, in order. */
  setupsFor(automations: Automation[]): SourceSetup[]
  /** Sends the status of tasks back, whichever kind of work they are. */
  reporter?: Source
  /** Why an unfinished task from here is of no use any more. Undefined when it still is. */
  whyOver?(task: Task, signal: AbortSignal): Promise<string | undefined>
  /** For items that you can hand over by their link, also those that Kiln wouldn't take in by itself. */
  byLink?: {
    /** Undefined when the link leads elsewhere. */
    keyIn(link: string): string | undefined
    /** Throws when there is no use in taking it in. */
    read(key: string, signal: AbortSignal): Promise<SourceItem>
  }
}

export interface IntakeOptions {
  store: TaskStore
  runner: Pick<TaskRunner, 'factory' | 'factoryFor' | 'automations' | 'wake' | 'waitingForTicket' | 'changeTicket' | 'waitingForOthers' | 'changeBlockers' | 'cancel' | 'end'>
  sources: SourceSetup[]
  automated?: AutomatedSource[]
  checkEveryMs?: number
  /** For tests of schedules, and of plans that start by themselves. */
  now?: () => Date
}

/** One kind of work from one source. */
interface Watched extends SourceSetup {
  status: SourceStatus
  /** By key, with when Kiln looked at it. */
  skipped: Map<string, SkippedItem & { at: number }>
  /** Tickets that weren't ready, by key, with when they had last changed as Kiln read them. */
  read: Map<string, string>
}

/** One source with all kinds of work that come from it. */
interface Place {
  name: string
  /** The first one that an item fits takes it. */
  kinds: Watched[]
  /** The last ones of `kinds`, from `config.json`. */
  fixed: Watched[]
  automated?: AutomatedSource
  /** What went wrong when Kiln last looked for tasks that nobody needs any more. */
  overProblems: string[]
  timer?: NodeJS.Timeout
  updates?: StatusUpdates
}

/** Turns what is ready in each source into tasks, and tells the source how they are going. Each source is checked on its own, so one that fails or hangs
 * holds up no other. */
export class Intake {
  readonly #opts: IntakeOptions
  readonly #places: Place[]
  readonly #schedules: Schedules
  #scheduleTimer?: NodeJS.Timeout
  readonly #closed = new AbortController()

  constructor(opts: IntakeOptions) {
    this.#opts = opts
    this.#schedules = new Schedules(opts)
    const names = [...opts.sources.map(({ source }) => source.name), ...(opts.automated ?? []).map(({ name }) => name)]
    this.#places = [...new Set(names)].map((name) => {
      const fixed = opts.sources.filter(({ source }) => source.name === name).map(watch)
      const automated = opts.automated?.find((other) => other.name === name)
      const source = fixed.map((kind) => kind.source).find(({ report }) => report) ?? automated?.reporter
      const updates = source?.report && new StatusUpdates({ store: opts.store, source, report: source.report, checkEveryMs: opts.checkEveryMs })
      const place: Place = { name, kinds: fixed, fixed, automated, updates, overProblems: [] }
      this.#findKinds(place)
      return place
    })
  }

  /** Checks every source now, then again about once a minute. */
  start(): void {
    for (const place of this.#places) {
      place.updates?.start()
      void this.#keepChecking(place)
    }
    this.#schedules.check()
    // On its own, so a source that hangs holds up no schedule.
    this.#scheduleTimer = setInterval(() => this.#schedules.check(), Math.min(this.#opts.checkEveryMs ?? SCHEDULES_EVERY_MS, SCHEDULES_EVERY_MS))
  }

  /** Starts a schedule now, whatever its times. Throws a `NotNowError` when it can't. */
  runNow(automation: string): void {
    this.#schedules.run(automation)
  }

  close(): void {
    this.#closed.abort()
    clearInterval(this.#scheduleTimer)
    for (const { timer, updates } of this.#places) {
      clearTimeout(timer)
      updates?.close()
    }
  }

  status(): SourceStatus[] {
    // What is sent back is the same for all kinds, so it is said once.
    const paused = this.#opts.store.pausedKinds()
    const found = this.#places.flatMap(({ name, kinds, updates, overProblems }): SourceStatus[] => kinds.map((kind, index) => ({ ...kind.status, pausedAt: paused.get(kindKey(name, kind.automation?.name)), ...this.#today(kind), ...(index === 0 ? { problems: [...kind.status.problems, ...overProblems], updates: updates?.status() } : {}) })))
    return [...found, ...this.#schedules.status()]
  }

  /** Checks every source once. */
  async check(): Promise<void> {
    this.#schedules.check()
    await Promise.all(this.#places.map((place) => this.#check(place)))
  }

  /** Reads the automations again, because the factory can change while Kiln runs. Those that are the same keep what is known. */
  #findKinds(place: Place): void {
    const { automated, fixed, kinds } = place
    if (!automated) return
    let automations: Automation[]
    try {
      automations = this.#opts.runner.automations()
    } catch {
      // With mistakes in the factory nothing comes in, and each check says so.
      return
    }
    const known = new Map(kinds.map((kind) => [idOf(kind), kind]))
    place.kinds = [...automated.setupsFor(automations).map((setup) => known.get(idOf(setup)) ?? watch(setup)), ...fixed]
  }

  async #keepChecking(place: Place): Promise<void> {
    await this.#check(place)
    if (this.#closed.signal.aborted) return
    const retryAt = Math.max(0, ...place.kinds.map(({ status }) => Date.parse(status.retryAt ?? '') || 0))
    const wait = Math.max(this.#opts.checkEveryMs ?? 60_000, retryAt - Date.now())
    // A longer wait would overflow the timer and run at once.
    place.timer = setTimeout(() => void this.#keepChecking(place), Math.min(wait, DAY_MS))
  }

  /** Never throws. What went wrong is in the status, and the next check tries again. */
  async #check(place: Place): Promise<void> {
    this.#findKinds(place)
    const { kinds } = place
    const taken = new Set<string>()
    let failed: Pick<SourceStatus, 'down' | 'retryAt'> | undefined
    for (const kind of kinds) {
      const { status } = kind
      // A later kind could take what belongs to one that couldn't look.
      if (!failed) {
        try {
          const found = await this.#takeIn(kind, kinds, taken)
          if (this.#closed.signal.aborted) return
          Object.assign(status, { ...found, down: undefined, retryAt: undefined })
        } catch (err) {
          if (this.#closed.signal.aborted) return
          failed = { down: messageOf(err), retryAt: err instanceof SourceDownError ? err.retryAt?.toISOString() : undefined }
        }
      }
      if (failed) Object.assign(status, failed)
      status.checkedAt = new Date().toISOString()
    }
    if (place.automated && !failed) this.#lookForOrphans(place)
    await this.#endWhatIsOver(place)
  }

  /** Ends tasks that nobody needs any more, whether their kind of work still takes in new ones or not. */
  async #endWhatIsOver(place: Place): Promise<void> {
    const { name, automated } = place
    place.overProblems = []
    const { runner, store } = this.#opts
    const { signal } = this.#closed
    if (!automated?.whyOver) return
    for (const task of store.list().filter(({ source, state }) => source === name && !isFinal(state))) {
      try {
        // Once the review is posted, GitHub counts the request as answered.
        const isPosted = postedIn(store.history(task.id)) !== undefined
        const reason = await automated.whyOver(isPosted && task.pull ? { ...task, pull: { ...task.pull, byHand: true } } : task, signal)
        if (signal.aborted) return
        if (reason) await runner.end(task.id, reason)
      } catch (err) {
        if (signal.aborted) return
        // The next check tries again. When the whole source is down, its kinds say so already.
        if (err instanceof SourceDownError) return
        place.overProblems.push(`${task.dedupeKey.slice(name.length + 1)}: ${messageOf(err)}`)
      }
    }
  }

  /** Makes a task of what is behind this link, or gives the one that is there. Throws when Kiln can't. */
  async handOver(link: string): Promise<AddedFile> {
    const { runner, store } = this.#opts
    const found = this.#places.flatMap(({ name, automated }) => {
      const key = automated?.byLink?.keyIn(link)
      return automated?.byLink && key !== undefined ? [{ name, automated, byLink: automated.byLink, key }] : []
    })[0]
    if (!found) throw new Error('Give the link of a pull request on GitHub, such as https://github.com/owner/name/pull/12')
    const { name, automated, byLink } = found
    const [named, number] = found.key.split('#') as [string, string]
    const repo = runner.factory().repositories.find((other) => other.toLowerCase() === named.toLowerCase())
    if (!repo) throw new Error(`The factory doesn't list the repository ${named}. Add it to factory.yaml`)
    const key = `${name}:${repo}#${number}`
    const existing = store.byKey(key)
    if (existing && (!isFinal(existing.state) || !existing.pull)) return { task: existing, result: 'already added' }
    if (existing) {
      const item = await byLink.read(`${repo}#${number}`, this.#closed.signal)
      // It can have started meanwhile.
      if (!isFinal(store.get(existing.id)!.state)) return { task: store.get(existing.id)!, result: 'already added' }
      store.askAgain(existing.id, item)
      runner.wake()
      return { task: store.get(existing.id)!, result: 'asked again' }
    }
    const kinds = automated.setupsFor(runner.automations()).flatMap(({ automation }) => (automation && (automation.repositories?.includes(repo) ?? true) ? [automation] : []))
    // One that is turned off still says how to do it.
    const automation = kinds.find(({ enabled }) => enabled) ?? kinds[0]
    if (!automation) throw new Error(`The factory doesn't say how to review a pull request in ${repo}. Add an automation for "pull_request_review_requested", as FACTORY.md shows`)
    const { title, text, url, pull } = await byLink.read(`${repo}#${number}`, this.#closed.signal)
    const { task, created } = store.add({ source: name, dedupeKey: key, repo, title, text, url, pull, workflow: runner.factoryFor(repo, automation.name).name, automation: automation.name })
    runner.wake()
    return { task: store.get(task.id) ?? task, result: created ? 'added' : 'already added' }
  }

  /** Tells you about waiting tasks that nothing looks at any more. */
  #lookForOrphans({ name, kinds }: Place): void {
    const { runner, store } = this.#opts
    const plans = store.plans()
    for (const task of runner.waitingForOthers(name)) {
      const { id, automation, blockedBy } = task
      if (kinds.some((kind) => kind.automation?.name === automation)) continue
      if (planOf(task, plans) && blockedBy.every((other) => store.byKey(other))) continue
      runner.changeBlockers(id, { trouble: automation === undefined ? 'config.json no longer has the label that it came with' : `The factory no longer has the automation "${automation}" that found it` })
    }
  }

  async #takeIn(watched: Watched, kinds: Watched[], taken: Set<string>): Promise<Pick<SourceStatus, 'problems' | 'held' | 'skipped'>> {
    const { source, automation, mistake, skipped } = watched
    const { store, runner } = this.#opts
    const { signal } = this.#closed
    const { repositories } = runner.factory()
    const { items, problems: listProblems } = await source.list(repositories, signal)
    const isOn = automation?.enabled !== false
    // Only what no earlier kind has. It stays theirs when their limit is reached, too.
    const own = isOn ? items.filter(({ key }) => !taken.has(key)) : []
    for (const { key } of own) taken.add(key)
    const isPaused = store.pausedKinds().has(kindKey(source.name, automation?.name))
    const ready = mistake ? [] : own
    const plans = await takeInPlans(source, isPaused ? [] : ready, {
      store, runner, repositories, signal, now: this.#opts.now,
      rule: { upTo: watched.startPlansUpTo, left: () => watched.newTasksPerDay - (this.#today(watched).addedToday ?? 0), isOff: isPaused || !isOn || mistake !== undefined },
    }, automation?.name)
    const problems = [...(mistake ? [mistake] : []), ...listProblems, ...plans.problems, ...(await this.#lookForChanges(watched, items)), ...(await this.#lookAtWaiting(watched))]
    const planned = new Set(store.plans().flatMap(({ tickets, next }) => [...tickets, ...(next?.tickets ?? [])]).map(({ key }) => key.toLowerCase()))
    const fresh = signal.aborted ? [] : ready.filter(({ key, isPlan }) => !store.byKey(keyOf(source, key)) && !planned.has(keyOf(source, key).toLowerCase()) && !(isPlan && source.readPlan))
    const again = signal.aborted ? [] : await this.#askedAgain(source, ready, problems, isPaused)
    for (const key of skipped.keys()) if (![...fresh, ...again].some((item) => item.key === key)) skipped.delete(key)

    let held = 0
    for (const { key, title, url, id } of again) {
      if (signal.aborted) break
      if (isPaused) {
        held += 1
        continue
      }
      try {
        const item = await source.read(key, signal)
        if (signal.aborted) break
        if (!item || !isFinal(store.get(id)!.state)) continue
        if (item.skip) {
          skipped.set(key, { key, title, url, reason: item.skip, at: Date.now() })
          continue
        }
        skipped.delete(key)
        store.askAgain(id, item)
        runner.wake()
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${key}: ${messageOf(err)}`)
      }
    }
    for (const listed of fresh) {
      if (isPaused) {
        if (!skipped.has(listed.key)) held += 1
        continue
      }
      const { key } = listed
      // It went into a group with one before it.
      if (automation?.sameRule && store.byKey(keyOf(source, key))) {
        skipped.delete(key)
        continue
      }
      if (Date.now() - (skipped.get(key)?.at ?? 0) < LOOK_AGAIN_MS) continue
      if (this.#today(watched).nextAt !== undefined) {
        // Not looked at now, so it still counts as skipped if it was.
        if (!skipped.has(key)) held += 1
        continue
      }
      try {
        const reason = await this.#add(watched, kinds, listed, repositories, fresh)
        if (signal.aborted) break
        if (reason) skipped.set(key, { key, title: listed.title, url: listed.url, ...(typeof reason === 'string' ? { reason } : reason), at: Date.now() })
        else skipped.delete(key)
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${key}: ${messageOf(err)}`)
      }
    }
    return { problems, held, skipped: [...plans.skipped, ...[...skipped.values()].map(({ at: _, ...item }) => item)] }
  }

  /** The items whose task has to start again. One that is still at work on what is gone ends first, but not while its kind is paused. */
  async #askedAgain(source: Source, items: ReadyItem[], problems: string[], isPaused: boolean): Promise<(ReadyItem & { id: number })[]> {
    const { runner, store } = this.#opts
    const again: (ReadyItem & { id: number })[] = []
    if (!source.isAskedAgain) return again
    for (const item of items) {
      const task = store.byKey(keyOf(source, item.key))
      if (!task || (!isFinal(task.state) && (!source.replaces || isPaused))) continue
      const history = store.history(task.id)
      const at = history.findLast(({ type }) => type === 'state')?.at
      const known = { ...item, id: task.id }
      try {
        if (source.replaces && task.state === 'cancelled') {
          // Kiln gives a reason when it ends one, and you don't. Yours stay ended.
          if (task.reason !== undefined) again.push(known)
          continue
        }
        // Closed without a merge, and open again.
        if (source.replaces && task.state === 'done' && judgedIn(history) && !sinceAsked(history).some(({ type }) => type === 'update.put_aside')) {
          again.push(known)
          continue
        }
        const commit = lastCommit(sinceAsked(history), {})
        if (!at || !(await source.isAskedAgain(item.key, { at, commit }, this.#closed.signal))) continue
        if (this.#closed.signal.aborted) break
        await runner.cancel(task.id, NEW_COMMITS)
        if (isFinal(store.get(task.id)!.state)) again.push(known)
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${item.key}: ${messageOf(err)}`)
      }
    }
    return again
  }

  /** Has tickets checked again that weren't ready and were changed since. Gives what went wrong. */
  async #lookForChanges({ source, automation, read }: Watched, items: ReadyItem[]): Promise<string[]> {
    const { runner, store } = this.#opts
    const { signal } = this.#closed
    const problems: string[] = []
    const plans = store.plans()
    // You are asked about any change in a plan.
    const waiting = runner.waitingForTicket(source.name).filter((task) => task.automation === automation?.name && !planOf(task, plans))
    const same = (key: string) => key.toLowerCase()
    const waitingKeys = new Set<string>()
    for (const { id, dedupeKey, title, firstTitle = title, text, others = [] } of waiting) {
      // A group is checked again once, with all that changed in it.
      const issues = [{ key: dedupeKey, title: firstTitle, text }, ...others]
      for (const { key } of issues) waitingKeys.add(same(key))
      let hasRead = false
      const seen: [string, string][] = []
      for (const { key, changedAt } of items) {
        const issue = issues.find((one) => same(one.key) === same(keyOf(source, key)))
        if (!issue || (changedAt !== undefined && read.get(key) === changedAt)) continue
        try {
          const item = await source.read(key, signal)
          if (signal.aborted) return problems
          if (item && !item.skip) {
            Object.assign(issue, { title: item.title, text: item.text })
            hasRead = true
          }
          // Times can be in whole seconds, so another change right after this one would look the same.
          if (changedAt !== undefined && Date.now() - Date.parse(changedAt) > 5000) seen.push([key, changedAt])
        } catch (err) {
          if (err instanceof SourceDownError) throw err
          problems.push(`${key}: ${messageOf(err)}`)
        }
      }
      const [first, ...rest] = issues
      if (hasRead) runner.changeTicket(id, { title: first!.title, text: first!.text, ...(rest.length > 0 ? { others: rest } : {}) })
      // Only now, so that nothing is lost when the source goes down halfway through a group.
      for (const [key, changedAt] of seen) read.set(key, changedAt)
    }
    for (const key of read.keys()) if (!waitingKeys.has(same(keyOf(source, key)))) read.delete(key)
    return problems
  }

  /** Adds the item as a task, or gives the reason why not. */
  async #add({ source, automation: kindOfWork }: Watched, kinds: Watched[], { key }: ReadyItem, repositories: string[], fresh: ReadyItem[]): Promise<string | Pick<SkippedItem, 'reason' | 'taskId'> | undefined> {
    const { store, runner } = this.#opts
    const automation = kindOfWork?.name
    const item = await source.read(key, this.#closed.signal)
    if (!item || this.#closed.signal.aborted) return undefined
    if (item.skip) return item.skip
    // It got parts just now, so the next check reads it as a plan.
    if (item.isPlan && source.readPlan) return undefined
    const whole = await this.#wholeOf(source, kinds, key)
    if (this.#closed.signal.aborted) return undefined
    if (whole) return `It is part of ${whole}, which is handed over as a whole. To build it alone, take the label off that one`
    const { repo, title, text, url, pull, reportedBy } = item
    if (!repositories.includes(repo)) return `The factory doesn't list its repository, ${repo}. Add it to factory.yaml, or take the label off`
    const same = reportedBy === undefined ? undefined : this.#sameAs(source, item)
    if (same) return { reason: `It reports the same as ${same.dedupeKey.slice(source.name.length + 1)}, which has a task already. If it means something else, open an issue of your own that says so`, taskId: same.id }

    const blockers = item.blockedBy.map((blocker) => ({ ...blocker, key: keyOf(source, blocker.key) }))
    const missing = blockers.find((blocker) => blocker.state === 'missing' && !store.byKey(blocker.key))
    // Most likely a mistake in the text.
    if (missing) return `Blocked by ${missing.key.slice(source.name.length + 1)}, which can't be found. Correct that line in its text, or take it out`
    const loop = await this.#loopFrom(source, key, item.blockedBy)
    if (this.#closed.signal.aborted) return undefined
    if (loop) return `${loop}. Take one of the links away`

    const workflow = runner.factoryFor(repo, automation).name
    const { blockedBy = [], ...change } = lookAtBlockers(blockers, (other) => store.byKey(other))
    const others = kindOfWork?.sameRule && item.rule && item.blockedBy.length === 0 ? await this.#withSameRule(source, kinds, item, fresh, kindOfWork.sameRule - 1) : []
    if (this.#closed.signal.aborted) return undefined
    const group = others.length > 0 ? { title: `Fix ${others.length + 1} issues of ${item.rule}`, firstTitle: title, others: others.map((other) => ({ key: keyOf(source, other.key), title: other.title, text: other.text, url: other.url })) } : { title }
    const { task, created } = store.add({ source: source.name, dedupeKey: keyOf(source, key), repo, ...group, text, url, pull, reportedBy, workflow, automation, blockedBy })
    if (created && blockedBy.length > 0) store.record(task.id, change)
    runner.wake()
    return undefined
  }

  /** The plan that this item is a part of, when Kiln has no task for that. The whole can be another kind of work than its part. */
  async #wholeOf(source: Source, kinds: Watched[], key: string): Promise<string | undefined> {
    for (const kind of kinds) {
      if (kind.automation?.enabled === false) continue
      const parent = await kind.source.parentOf?.(key, this.#closed.signal)
      if (this.#closed.signal.aborted) return undefined
      if (parent && !this.#opts.store.byKey(keyOf(source, parent))) return parent
    }
    return undefined
  }

  /** Other new items that the same change can fix: of the same rule, in the same repository, and free to start. The rest get their own look. */
  async #withSameRule(source: Source, kinds: Watched[], first: SourceItem, fresh: ReadyItem[], most: number): Promise<SourceItem[]> {
    const { signal } = this.#closed
    const found: SourceItem[] = []
    for (const { key, rule, isPlan } of fresh) {
      if (found.length >= most) break
      if (key === first.key || rule !== first.rule || isPlan || !key.startsWith(`${first.repo}#`) || this.#opts.store.byKey(keyOf(source, key))) continue
      const item = await source.read(key, signal)
      if (signal.aborted) break
      if (!item || item.skip || item.isPlan || item.rule !== first.rule || item.reportedBy !== first.reportedBy || item.blockedBy.length > 0) continue
      if (item.reportedBy !== undefined && (this.#sameAs(source, item) || [first, ...found].some((other) => isSameFinding(other, item)))) continue
      if (await this.#wholeOf(source, kinds, key)) continue
      found.push(item)
    }
    return found
  }

  /** The task about the same finding. A finding that is reported again after its fix was merged is a new one. */
  #sameAs({ name }: Source, item: SourceItem): Task | undefined {
    const { store } = this.#opts
    return store.list().map(({ id }) => store.get(id)!).find((task) => {
      if (task.source !== name || task.reportedBy === undefined || task.repo !== item.repo) return false
      const { reportedBy, others = [], firstTitle = task.title } = task
      if (![{ title: firstTitle, text: task.text }, ...others].some((one) => isSameFinding({ ...one, reportedBy }, item))) return false
      const merged = store.history(task.id).findLast(({ type }) => type === 'pull_request.merged')
      return !merged || item.createdAt === undefined || Date.parse(item.createdAt) <= Date.parse(merged.at)
    })
  }

  /** Looks again at what tasks of this kind wait for. Gives what went wrong. */
  async #lookAtWaiting({ source, automation }: Watched): Promise<string[]> {
    const { runner, store } = this.#opts
    const { signal } = this.#closed
    const problems: string[] = []
    const plans = store.plans()
    for (const task of runner.waitingForOthers(source.name).filter((other) => other.automation === automation?.name)) {
      if (signal.aborted) break
      const { id, dedupeKey, title, text, blockedBy } = task
      const key = dedupeKey.slice(source.name.length + 1)
      try {
        const plan = planOf(task, plans)
        if (plan?.source?.name === source.name && !plan.ended) {
          // The plan says what it waits for. Here it only matters whether work that Kiln has no task for is done.
          if (blockedBy.every((other) => store.byKey(other))) continue
          const states = new Map((await source.blockersOf(key, signal)).map((blocker) => [keyOf(source, blocker.key).toLowerCase(), blocker.state]))
          if (signal.aborted) break
          runner.changeBlockers(id, { title, text, blockers: blockedBy.map((other) => ({ key: other, state: states.get(other.toLowerCase()) ?? 'open' })) })
          continue
        }
        const item = await source.read(key, signal)
        const loop = item && !item.skip && (await this.#loopFrom(source, key, item.blockedBy))
        if (signal.aborted) break
        const trouble = item ? item.skip || loop || undefined : `Its ticket is gone, closed, or no longer marked as ready`
        runner.changeBlockers(id, trouble !== undefined || !item ? { trouble } : { title: item.title, text: item.text, blockers: item.blockedBy.map((blocker) => ({ ...blocker, key: keyOf(source, blocker.key) })) })
      } catch (err) {
        if (err instanceof SourceDownError) throw err
        problems.push(`${key}: ${messageOf(err)}`)
      }
    }
    return problems
  }

  /** Follows what blocks what, and names a round trip. Undefined when there is none. */
  async #loopFrom(source: Source, start: string, blockers: Blocker[]): Promise<string | undefined> {
    // Repository names can be written in more than one way.
    const same = (key: string) => keyOf(source, key).toLowerCase()
    const names = new Map([[same(start), keyOf(source, start)]])
    const next = new Map<string, string[]>()
    const open = [{ key: start, blockers }]
    for (let at = open.shift(); at; at = open.shift()) {
      const waits = at.blockers.filter(({ state }) => state === 'open')
      next.set(same(at.key), waits.map(({ key }) => same(key)))
      for (const { key } of waits) {
        // One that has started waits for nothing any more.
        if (names.has(same(key)) || names.size >= MOST_BLOCKERS || this.#opts.store.byKey(keyOf(source, key))?.factoryVersion) continue
        names.set(same(key), keyOf(source, key))
        open.push({ key, blockers: await source.blockersOf(key, this.#closed.signal) })
      }
    }
    const loop = findLoop(same(start), next)
    return loop && loopLabel(loop.map((key) => names.get(key) ?? key))
  }

  /** How much of the limit is used. A task no longer counts 24 hours after it was added. */
  #today({ source, automation, newTasksPerDay: limit }: Watched): Pick<SourceStatus, 'addedToday' | 'nextAt'> {
    const added = this.#opts.store.whenAdded(source.name, new Date(Date.now() - DAY_MS), automation?.name)
    // With a limit that was lowered since, more than one has to fall out first.
    const last = added.at(-limit)
    return { addedToday: added.length, nextAt: last && new Date(Date.parse(last) + DAY_MS).toISOString() }
  }
}

function watch(setup: SourceSetup): Watched {
  const { source: { name, title, ready }, newTasksPerDay, automation } = setup
  const kind = automation && { name: automation.name, enabled: automation.enabled, stage: automation.stage }
  return { ...setup, status: { name, ...(kind ? { automation: kind } : {}), title, ready, newTasksPerDay, addedToday: 0, problems: [], held: 0, skipped: [] }, skipped: new Map(), read: new Map() }
}

const idOf = ({ automation, leftTo }: SourceSetup) => JSON.stringify([automation, leftTo])
const keyOf = (source: Source, key: string) => `${source.name}:${key}`
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))
