import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRedactor } from '../../src/redact.js'
import { GitHubApi } from '../../src/github.js'
import { GitHubIssues } from '../../src/sources/github.js'
import { Intake, type IntakeOptions } from '../../src/sources/intake.js'
import { SourceDownError, type Source, type SourceItem } from '../../src/sources/source.js'
import { TaskStore } from '../../src/store.js'
import { PROGRESS, type Progress } from '../../src/task.js'
import { startFakeGitHub, type FakeIssue } from './fake-github.js'

const REPO = 'your-name/your-repo'

let store: TaskStore
let changeTicket: ReturnType<typeof vi.fn<() => boolean>>
let changeBlockers: ReturnType<typeof vi.fn<IntakeOptions['runner']['changeBlockers']>>
let wake: ReturnType<typeof vi.fn<() => void>>
const intakes: Intake[] = []
beforeEach(() => {
  store = new TaskStore(path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-intake-')), 'kiln.db'), createRedactor({}))
  wake = vi.fn<() => void>()
  changeTicket = vi.fn<() => boolean>()
  changeBlockers = vi.fn<IntakeOptions['runner']['changeBlockers']>()
})
afterEach(() => {
  vi.useRealTimers()
  for (const intake of intakes.splice(0)) intake.close()
  store.close()
})

function intakeOf(sources: (Source | [Source, number])[], options: Partial<IntakeOptions> = {}, more: object = {}) {
  const runner = {
    factory: () => ({ name: 'Simple', repositories: [REPO], stages: [], problems: [] }),
    factoryFor: () => ({ name: 'Simple' }),
    wake,
    waitingForTicket: () => [],
    waitingForOthers: () => store.list().filter(({ state }) => state === 'blocked' || state === 'stuck'),
    changeBlockers,
    changeTicket,
    ...more,
  } as unknown as IntakeOptions['runner']
  const setups = sources.map((entry) => (Array.isArray(entry) ? { source: entry[0], newTasksPerDay: entry[1] } : { source: entry, newTasksPerDay: 10 }))
  const intake = new Intake({ store, runner, sources: setups, ...options })
  intakes.push(intake)
  return intake
}
const statusOf = (intake: Intake, index = 0) => intake.status()[index]!

/** What the shared tests need to do to a source. Items are named by number. */
interface World {
  source: Source
  put(number: number, item?: { title?: string; text?: string; ready?: boolean; blockedBy?: number; blockerDone?: boolean }): void
  key(number: number): string
  setDown(down: boolean): void
  /** The status that the source shows for the item. */
  shown(number: number): string | undefined
  close(): Promise<void>
}

/** Items in memory. It shows that a new source needs nothing but this contract. */
class MadeUpSource implements Source {
  readonly name: string
  readonly title = 'Made up'
  readonly ready = 'Whatever the test says'
  readonly items = new Map<string, SourceItem>()
  down = false
  readonly shown = new Map<string, Progress | undefined>()
  readonly report = {
    supported: PROGRESS,
    send: async (key: string, progress?: Progress) => {
      if (this.down) throw new SourceDownError('It is down.')
      this.shown.set(key, progress)
    },
  }

  constructor(name = 'made-up') {
    this.name = name
  }

  async list() {
    if (this.down) throw new SourceDownError('It is down.')
    return { items: [...this.items.values()], problems: [] }
  }

  async read(key: string) {
    if (this.down) throw new SourceDownError('It is down.')
    return this.items.get(key)
  }

  async blockersOf(key: string) {
    return this.items.get(key)?.blockedBy ?? []
  }
}

async function madeUpWorld(): Promise<World> {
  const source = new MadeUpSource()
  return {
    source,
    key: (number) => `item-${number}`,
    put(number, { title = `Issue ${number}`, text = '', ready = true, blockedBy, blockerDone } = {}) {
      const key = `item-${number}`
      const blockers = blockedBy === undefined ? [] : [{ key: `item-${blockedBy}`, state: blockerDone ? ('done' as const) : ('open' as const) }]
      if (ready) source.items.set(key, { key, repo: REPO, title, text, url: `https://example.com/${number}`, blockedBy: blockers })
      else source.items.delete(key)
    },
    setDown: (down) => void (source.down = down),
    shown: (number) => source.shown.get(`item-${number}`),
    close: async () => {},
  }
}

const STATUS_LABELS = { started: 'kiln: started', 'needs you': 'kiln: needs you', 'in review': 'kiln: in review', done: 'kiln: done' }

async function githubWorld(): Promise<World> {
  const issues: FakeIssue[] = []
  let changes = 0
  const github = await startFakeGitHub({ [REPO]: issues })
  const put = (issue: FakeIssue) => {
    const index = issues.findIndex(({ number }) => number === issue.number)
    if (index >= 0) issues[index] = issue
    else issues.push(issue)
  }
  return {
    source: new GitHubIssues({ label: 'ready', statusLabels: STATUS_LABELS, github: new GitHubApi({ api: github.url, token: async () => github.token }) }),
    key: (number) => `${REPO}#${number}`,
    put(number, { title, text, ready = true, blockedBy, blockerDone } = {}) {
      changes += 1
      put({ number, title, body: text, updatedAt: new Date(Date.UTC(2026, 0, 2, 0, changes)).toISOString(), labels: ready ? ['ready'] : [], blockedBy: blockedBy === undefined ? [] : [`${REPO}#${blockedBy}`] })
      if (blockedBy !== undefined && (blockerDone !== undefined || !issues.some((issue) => issue.number === blockedBy))) put({ number: blockedBy, labels: [], state: blockerDone ? 'closed' : 'open' })
    },
    setDown: (down) => void (github.broken = down ? { status: 502, body: '<html>' } : undefined),
    shown(number) {
      const labels = issues.find((issue) => issue.number === number)?.labels ?? []
      const shown = labels.filter((label) => label.startsWith('kiln: ')).map((label) => label.slice(6))
      expect(shown.length).toBeLessThan(2)
      return shown[0]
    },
    close: github.close,
  }
}

describe.each([
  ['a made-up source', madeUpWorld],
  ['GitHub issues', githubWorld],
])('every source: %s', (_name, createWorld) => {
  let world: World
  beforeEach(async () => {
    world = await createWorld()
  })
  afterEach(() => world.close())

  it('turns something ready into one task, however often it is seen', async () => {
    world.put(1, { title: 'Fix export', text: 'It does nothing.' })
    world.put(2, { ready: false })
    const intake = intakeOf([world.source])
    await intake.check()
    await intake.check()
    // A restart, which remembers nothing but the tasks.
    await intakeOf([world.source]).check()

    const { name } = world.source
    expect(store.list()).toMatchObject([
      {
        source: name,
        dedupeKey: `${name}:${world.key(1)}`,
        repo: REPO,
        title: 'Fix export',
        text: 'It does nothing.',
        url: expect.stringMatching(/^https:.*1$/),
        workflow: 'Simple',
        state: 'queued',
      },
    ])
    expect(wake).toHaveBeenCalledTimes(1)
    expect(statusOf(intake)).toMatchObject({ addedToday: 1, held: 0, skipped: [], problems: [], checkedAt: expect.any(String) })
  })

  it('does not add it again after its task ended', async () => {
    world.put(1)
    const intake = intakeOf([world.source])
    await intake.check()
    store.record(1, { state: 'cancelled' })
    await intake.check()
    expect(store.list()).toHaveLength(1)
  })

  it('adds no more than the limit, oldest first, and says how many wait', async () => {
    for (const number of [1, 2, 3, 4]) world.put(number)
    const intake = intakeOf([[world.source, 2]])
    await intake.check()
    expect(store.list().map(({ title }) => title)).toEqual(['Issue 1', 'Issue 2'])
    expect(statusOf(intake)).toMatchObject({ held: 2, addedToday: 2, newTasksPerDay: 2 })
    // A day after the oldest of the two, or of the newer one when only one is allowed now.
    const [first, second] = store.list().map(({ createdAt }) => new Date(Date.parse(createdAt) + 24 * 60 * 60 * 1000).toISOString())
    expect(statusOf(intake)?.nextAt).toBe(first)
    expect(statusOf(intakeOf([[world.source, 1]]))?.nextAt).toBe(second)
    expect(statusOf(intakeOf([[world.source, 3]]))?.nextAt).toBeUndefined()
    await intake.check()
    expect(store.list()).toHaveLength(2)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 60 * 60 * 1000 })
    await intake.check()
    expect(store.list()).toHaveLength(4)
    expect(statusOf(intake)).toMatchObject({ held: 0, addedToday: 2 })
  })

  it('adds something blocked as a task that waits, and passes on what its ticket says later', async () => {
    world.put(2, { blockedBy: 1 })
    const intake = intakeOf([world.source])
    await intake.check()
    const { name } = world.source
    expect(store.list()).toMatchObject([{ title: 'Issue 2', state: 'blocked', blockedBy: [`${name}:${world.key(1)}`], reason: `It waits for ${world.key(1)}` }])
    expect(statusOf(intake)).toMatchObject({ skipped: [], addedToday: 1 })

    world.put(2, { title: 'Changed', blockedBy: 1, blockerDone: true })
    await intake.check()
    expect(changeBlockers).toHaveBeenLastCalledWith(1, { title: 'Changed', text: expect.any(String), blockers: [{ key: `${name}:${world.key(1)}`, state: 'done' }] })
    world.put(2, { ready: false })
    await intake.check()
    expect(changeBlockers).toHaveBeenLastCalledWith(1, { trouble: expect.stringContaining('no longer marked as ready') })
  })

  it('adds something whose blocker is done like any other', async () => {
    world.put(2, { blockedBy: 1, blockerDone: true })
    await intakeOf([world.source]).check()
    expect(store.list()).toMatchObject([{ state: 'queued', blockedBy: [] }])
  })

  it('refuses what waits for itself, and names the loop', async () => {
    world.put(1, { blockedBy: 2 })
    world.put(2, { blockedBy: 1 })
    world.put(3, { blockedBy: 2 })
    const intake = intakeOf([world.source])
    await intake.check()
    expect(store.list()).toEqual([])
    const [one, two] = [world.key(1), world.key(2)]
    const reasons = Object.fromEntries(statusOf(intake).skipped.map(({ key, reason }) => [key, reason]))
    expect(reasons).toEqual({
      [one]: `These wait for each other, so none of them can start: ${one} → ${two} → ${one}. Take one of the links away`,
      [two]: `These wait for each other, so none of them can start: ${two} → ${one} → ${two}. Take one of the links away`,
      [world.key(3)]: `These wait for each other, so none of them can start: ${two} → ${one} → ${two}. Take one of the links away`,
    })

    world.put(1)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60 * 1000 })
    await intake.check()
    expect(store.list().map(({ title, state }) => [title, state]).sort()).toEqual([['Issue 1', 'queued'], ['Issue 2', 'blocked'], ['Issue 3', 'blocked']])
  })

  it('forgets a skipped one that is no longer ready', async () => {
    world.put(1, { blockedBy: 2 })
    world.put(2, { blockedBy: 1 })
    const intake = intakeOf([world.source])
    await intake.check()
    expect(statusOf(intake).skipped).toHaveLength(2)
    world.put(1, { ready: false })
    world.put(2, { ready: false })
    await intake.check()
    expect(statusOf(intake).skipped).toEqual([])
  })

  it('explains when it is down, tries again, and holds up no other source', async () => {
    world.put(1)
    world.setDown(true)
    const other = new MadeUpSource('other')
    other.items.set('a', { key: 'a', repo: REPO, title: 'From elsewhere', text: '', blockedBy: [] })
    const intake = intakeOf([world.source, other], { checkEveryMs: 20 })
    intake.start()
    await vi.waitFor(() => expect(statusOf(intake).down).toEqual(expect.any(String)))
    await vi.waitFor(() => expect(store.list()).toMatchObject([{ title: 'From elsewhere' }]))
    expect(statusOf(intake, 1).down).toBeUndefined()

    world.setDown(false)
    await vi.waitFor(() => expect(store.list()).toHaveLength(2))
    await vi.waitFor(() => expect(statusOf(intake).down).toBeUndefined())
  })

  it('passes on what a ticket says now, while its task waits for that', async () => {
    world.put(1, { title: 'Fix export', text: 'It does nothing.' })
    changeTicket.mockReturnValue(true)
    const intake = intakeOf([world.source], {}, { waitingForTicket: () => store.list() })
    await intake.check()
    await intake.check()
    changeTicket.mockClear()
    world.put(1, { title: 'Fix export', text: 'It must save a CSV file.' })
    await intake.check()
    expect(changeTicket).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ title: 'Fix export', text: 'It must save a CSV file.' }))
  })

  it('is told how its task is going', async () => {
    world.put(1)
    const intake = intakeOf([world.source])
    intake.start()
    await vi.waitFor(() => expect(store.list()).toHaveLength(1))
    expect(world.shown(1)).toBeUndefined()
    for (const [state, shown] of [['running', 'started'], ['waiting', 'needs you'], ['running', 'started'], ['stuck', 'needs you'], ['done', 'done']] as const) {
      store.record(1, { state })
      await vi.waitFor(() => expect(world.shown(1)).toBe(shown))
    }
    await vi.waitFor(() => expect(statusOf(intake).updates).toEqual({ supported: PROGRESS, unsent: 0, problems: [] }))
  })

  it('is told when a task is in review, and when that is over', async () => {
    world.put(1)
    intakeOf([world.source]).start()
    await vi.waitFor(() => expect(store.list()).toHaveLength(1))
    store.record(1, { state: 'in_review', pullRequest: 'https://github.com/me/app/pull/2' })
    await vi.waitFor(() => expect(world.shown(1)).toBe('in review'))
    store.record(1, { state: 'done' })
    await vi.waitFor(() => expect(world.shown(1)).toBe('done'))
  })

  it('shows no status any more when the task was cancelled', async () => {
    world.put(1)
    intakeOf([world.source]).start()
    await vi.waitFor(() => expect(store.list()).toHaveLength(1))
    store.record(1, { state: 'running' })
    await vi.waitFor(() => expect(world.shown(1)).toBe('started'))
    store.record(1, { state: 'cancelled' })
    await vi.waitFor(() => expect(world.shown(1)).toBeUndefined())
  })

  it('gets the newest status once it is back, also after Kiln restarted', async () => {
    world.put(1)
    const intake = intakeOf([world.source], { checkEveryMs: 20 })
    intake.start()
    await vi.waitFor(() => expect(store.list()).toHaveLength(1))
    world.setDown(true)
    store.record(1, { state: 'running' })
    store.record(1, { state: 'done' })
    await vi.waitFor(() => expect(statusOf(intake).updates).toMatchObject({ unsent: 1, down: expect.any(String) }))
    intake.close()

    world.setDown(false)
    intakeOf([world.source]).start()
    await vi.waitFor(() => expect(world.shown(1)).toBe('done'))
  })
})

describe('Intake', () => {
  const add = (source: MadeUpSource, key: string, more: Partial<SourceItem> = {}) =>
    source.items.set(key, { key, repo: REPO, title: key, text: '', blockedBy: [], ...more })

  it("skips what is for a repository that the factory doesn't list", async () => {
    const source = new MadeUpSource()
    add(source, 'a', { repo: 'some/other' })
    const intake = intakeOf([source])
    await intake.check()
    expect(store.list()).toEqual([])
    expect(statusOf(intake).skipped).toMatchObject([{ key: 'a', reason: expect.stringContaining("The factory doesn't list its repository, some/other") }])
  })

  it('goes on after one item that fails', async () => {
    const source = new MadeUpSource()
    add(source, 'a')
    add(source, 'b')
    const read = source.read.bind(source)
    source.read = async (key) => {
      if (key === 'a') throw new Error('it has no description')
      return read(key)
    }
    const intake = intakeOf([source])
    await intake.check()
    expect(store.list()).toMatchObject([{ title: 'b' }])
    expect(statusOf(intake)).toMatchObject({ problems: ['a: it has no description'] })
    expect(statusOf(intake).down).toBeUndefined()
  })

  it('waits as long as the source asks for', async () => {
    const source = new MadeUpSource()
    const list = vi.fn(async () => {
      throw new SourceDownError('Too many questions.', new Date(Date.now() + 60_000))
    })
    source.list = list
    const intake = intakeOf([source], { checkEveryMs: 5 })
    intake.start()
    await vi.waitFor(() => expect(statusOf(intake).retryAt).toBeDefined())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('sends the other statuses when one fails, and says which', async () => {
    const source = new MadeUpSource()
    const { send } = source.report
    source.report.send = async (key, progress) => {
      if (key === 'a') throw new Error('it is locked')
      return send(key, progress)
    }
    const intake = intakeOf([source])
    for (const key of ['a', 'b']) store.add({ source: 'made-up', dedupeKey: `made-up:${key}`, repo: REPO, title: key, text: '', workflow: 'Simple' })
    intake.start()
    for (const id of [1, 2]) store.record(id, { state: 'running' })
    await vi.waitFor(() => expect(source.shown.get('b')).toBe('started'))
    expect(statusOf(intake).updates).toMatchObject({ unsent: 1, problems: ['a: it is locked'] })
    expect(statusOf(intake).updates?.down).toBeUndefined()
  })

  it('leaves alone what ended before status updates were turned on, and tasks from elsewhere', async () => {
    const source = new MadeUpSource()
    store.add({ source: 'made-up', dedupeKey: 'made-up:old', repo: REPO, title: 'old', text: '', workflow: 'Simple' })
    store.record(1, { state: 'done' })
    store.add({ source: 'manual', dedupeKey: 'manual:x', repo: REPO, title: 'x', text: '', workflow: 'Simple' })
    store.add({ source: 'made-up', dedupeKey: 'made-up:new', repo: REPO, title: 'new', text: '', workflow: 'Simple' })
    intakeOf([source]).start()
    for (const id of [2, 3]) store.record(id, { state: 'running' })
    await vi.waitFor(() => expect(source.shown.get('new')).toBe('started'))
    expect([...source.shown.keys()]).toEqual(['new'])
  })

  it('adds nothing once it is closed', async () => {
    const source = new MadeUpSource()
    add(source, 'a')
    const intake = intakeOf([source])
    const checking = intake.check()
    intake.close()
    await checking
    expect(store.list()).toEqual([])
  })
})

it('says once what went wrong while it looked for tasks that are over, also when a kind of work fails', async () => {
  store.add({ source: 'made-up', dedupeKey: 'made-up:1', repo: REPO, title: 'One', text: '', workflow: 'Simple' })
  const source = { name: 'made-up', title: 'Made up', ready: '', list: () => Promise.reject(new Error('The factory has a mistake')) } as unknown as Source
  let problem: string | undefined = 'It has no answer'
  const whyOver = () => (problem === undefined ? Promise.resolve(undefined) : Promise.reject(new Error(problem)))
  const intake = intakeOf([], { automated: [{ name: 'made-up', setupsFor: () => [{ source, newTasksPerDay: 10 }], whyOver }] }, { automations: () => [] })
  for (let count = 0; count < 3; count++) await intake.check()
  expect(statusOf(intake)).toMatchObject({ down: 'The factory has a mistake', problems: ['1: It has no answer'] })
  problem = undefined
  await intake.check()
  expect(statusOf(intake).problems).toEqual([])
})
