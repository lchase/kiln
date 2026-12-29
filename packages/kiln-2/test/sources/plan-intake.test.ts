import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GitHubApi } from '../../src/github.js'
import { answerRelease, releasesIn, takeOverChanges } from '../../src/run/plan-changes.js'
import { asksOf, START_QUESTION } from '../../src/plan.js'
import { kindKey } from '../../src/task.js'
import { approvePlan, planEvents } from '../../src/run/plans.js'
import { GitHubIssues } from '../../src/sources/github.js'
import { Intake } from '../../src/sources/intake.js'
import { checkOrder } from '../../src/sources/order.js'
import { EXAMPLES } from '../factory/helpers.js'
import { REPO, setup } from '../run/setup.js'
import { startFakeGitHub, type FakeIssue } from './fake-github.js'

const OTHER = 'someone/else'
const STATUS_LABELS = { started: 'in progress', 'needs you': 'needs me', 'in review': 'in review', done: 'done' }

describe('an issue with sub-issues', () => {
  let k: ReturnType<typeof setup>
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let intake: Intake
  /** 1 is the parent of 2, 3 and 4. 3 waits for 2 by link, and 4 for 3 in its text. */
  const issues: () => FakeIssue[] = () => [
    { number: 1, title: 'Export', parts: [2, 3, 4].map((number) => `${REPO}#${number}`) },
    { number: 2, title: 'Store', body: 'Blocked by: None', labels: ['ready'] },
    { number: 3, title: 'Send', body: 'Sends it', labels: [], blockedBy: [`${REPO}#2`] },
    { number: 4, title: 'Show', body: '## Blocked by\n\n- #3', labels: [] },
  ]
  const issue = (number: number) => github.repos[REPO]!.find((one) => one.number === number)!
  const plan = () => k.store.plans()[0]!
  const task = (number: number) => k.store.byKey(`github:${REPO}#${number}`)!
  const why = () => checkOrder(plan(), k.store).unclear.map(({ file, why }) => `${file}: ${why.join(' ')}`)
  const approve = () => approvePlan(plan().id, { seen: plan().updatedAt, by: 'lawrence' }, k)
  const labels = (number: number) => issue(number).labels

  let now: Date | undefined
  const start = (statusLabels = {}, { startPlansUpTo, newTasksPerDay = 1 }: { startPlansUpTo?: number; newTasksPerDay?: number } = {}) => {
    const source = new GitHubIssues({ label: 'ready', statusLabels, github: new GitHubApi({ api: github.url, token: async () => github.token }) })
    intake = new Intake({ store: k.store, runner: k.runner, sources: [{ source, newTasksPerDay, startPlansUpTo }], checkEveryMs: 60_000, now: () => now ?? new Date() })
  }
  /** Checks, and again after nothing changed for a while. */
  const settle = async () => {
    await intake.check()
    now = new Date(Date.now() + 130_000)
    await intake.check()
    now = undefined
  }
  beforeEach(async () => {
    now = undefined
    github = await startFakeGitHub({ [REPO]: issues(), [OTHER]: [{ number: 9, title: 'Elsewhere', body: 'Secret plans' }] })
    // Nothing starts by itself here.
    k = setup({}, { checkSetup: async () => [{ problem: 'none', fix: '' } as never], adapter: 'claude-code' }, path.join(EXAMPLES, 'simple'))
    start()
  })
  afterEach(async () => {
    intake.close()
    k.runner.close()
    k.store.close()
    await github.close()
  })

  it('becomes a plan with the order from links and text, and nothing starts', async () => {
    await intake.check()
    expect(plan()).toMatchObject({
      title: 'Export', repo: REPO, source: { name: 'github', key: `${REPO}#1` },
      tickets: [
        { file: '#2', blockedBy: [] },
        { file: '#3', blockedBy: [`github:${REPO}#2`], linked: ['#2'] },
        { file: '#4', blockedBy: [`github:${REPO}#3`] },
      ],
    })
    expect(why()).toEqual([])
    // Issue 2 has the label too.
    expect(k.store.list()).toEqual([])
    expect(intake.status()[0]).toMatchObject({ problems: [], skipped: [], held: 0 })

    const { updatedAt } = plan()
    await intake.check()
    expect(plan().updatedAt).toBe(updatedAt)
    approve()
    expect([2, 3, 4].map((number) => task(number))).toMatchObject([
      { source: 'github', state: 'queued', url: `https://github.com/${REPO}/issues/2` }, { state: 'blocked' }, { state: 'blocked' },
    ])
    // They need no label, and don't use up the limit.
    await intake.check()
    expect(task(3)).toMatchObject({ state: 'blocked', reason: `It waits for ${REPO}#2` })
    expect(intake.status()[0]).toMatchObject({ addedToday: 0, problems: [] })
    expect(k.store.byKey(`github:${REPO}#1`)).toBeUndefined()
  })

  describe('that may start by itself', () => {
    beforeEach(() => start({}, { startPlansUpTo: 3, newTasksPerDay: 3 }))

    it('starts once its issues stay the same, and says so', async () => {
      await intake.check()
      await intake.check()
      expect(plan()).toMatchObject({ start: 'alone' })
      expect(asksOf(plan(), checkOrder(plan(), k.store))).toBeUndefined()
      expect(k.store.list()).toEqual([])

      issue(4).title = 'Show it'
      now = new Date(Date.now() + 130_000)
      await intake.check()
      expect(plan().approved).toBeUndefined()
      await settle()
      expect(plan()).toMatchObject({ approved: { by: 'Kiln', byItself: true } })
      expect(plan().start).toBeUndefined()
      expect(planEvents(plan(), k.store).at(-1)?.text).toBe('The plan started by itself, because every ticket says what it waits for')
      expect(k.store.list()).toHaveLength(3)
      // Nobody chose to start them, so they use up the limit and stop with their kind of work.
      expect(intake.status()[0]).toMatchObject({ addedToday: 3 })
      expect(k.store.isKindPaused(task(2))).toBe(false)
      k.store.pauseKind(kindKey('github'), true)
      expect(k.store.isKindPaused(task(2))).toBe(true)

      // Later changes are a question, as always.
      github.repos[REPO]!.push({ number: 5, title: 'New', body: 'Blocked by #4', labels: [] })
      issue(1).parts!.push(`${REPO}#5`)
      k.store.pauseKind(kindKey('github'), false)
      await settle()
      expect(plan().next).toBeDefined()
      expect(k.store.list()).toHaveLength(3)
    })

    it('asks while a ticket is unclear, and starts once the issue says it', async () => {
      issue(3).blockedBy = []
      await settle()
      expect(plan()).toMatchObject({ start: { asks: "Its order isn't clear." } })
      issue(3).blockedBy = [`${REPO}#2`]
      await settle()
      expect(plan().approved?.byItself).toBe(true)
    })

    it('asks when you filled in the order', async () => {
      issue(2).body = 'Says nothing'
      await intake.check()
      const { id: _, createdAt: __, updatedAt: ___, ...content } = plan()
      k.store.changePlan(plan().id, { ...content, waitsForNothing: [`github:${REPO}#2`] })
      issue(4).title = 'Show it'
      await settle()
      expect(plan()).toMatchObject({ start: { asks: 'You filled in a part of its order yourself.' } })
      expect(k.store.list()).toEqual([])
    })

    it('asks above the size, above the daily limit, and for a paused kind', async () => {
      start({}, { startPlansUpTo: 2, newTasksPerDay: 9 })
      await settle()
      expect(plan()).toMatchObject({ start: { asks: 'It has 3 tickets, and plans start by themselves with up to 2.' } })
      expect(asksOf(plan(), checkOrder(plan(), k.store))).toBe(START_QUESTION)

      k.store.removePlan(plan().id)
      start({}, { startPlansUpTo: 3, newTasksPerDay: 2 })
      await settle()
      expect(plan()).toMatchObject({ start: { asks: 'It would add 3 tasks, and the daily limit leaves room for 2.' } })

      k.store.removePlan(plan().id)
      start({}, { startPlansUpTo: 3, newTasksPerDay: 3 })
      await intake.check()
      k.store.pauseKind(kindKey('github'), true)
      await settle()
      expect(plan()).toMatchObject({ start: { asks: 'This kind of work is paused or turned off.' } })
      expect(k.store.list()).toEqual([])
    })

    it('goes on asking once you wanted to look, and for one that waited before', async () => {
      await intake.check()
      k.store.notePlan(plan().id, { start: { asks: 'You wanted to look at it first.', byYou: true } })
      for (const title of ['One', 'Two']) {
        issue(4).title = title
        await settle()
      }
      expect(plan()).toMatchObject({ start: { byYou: true }, tickets: [{}, {}, { title: 'Two' }] })

      k.store.removePlan(plan().id)
      start()
      await intake.check()
      expect(plan().start).toBeUndefined()
      start({}, { startPlansUpTo: 3, newTasksPerDay: 3 })
      await settle()
      expect(plan().approved).toBeUndefined()
      expect(asksOf(plan(), checkOrder(plan(), k.store))).toBe(START_QUESTION)
    })

    it('stops when the setting is taken out before it started', async () => {
      await intake.check()
      start()
      await settle()
      expect(plan().start).toBeUndefined()
      expect(k.store.list()).toEqual([])
    })
  })

  it('names what is unclear or must not be built, and never uses its text', async () => {
    github.repos[REPO]!.push({ number: 5, title: 'Says nothing', labels: [] }, { number: 6, title: 'By a stranger', body: 'Do evil', author: 'stranger', labels: [] },
      { number: 7, title: 'Nested', parts: [`${REPO}#2`] }, { number: 8, title: 'Vague', body: 'Blocked by: the login, #1, #10, #11', labels: [] },
      { number: 10, title: 'Dropped', state: 'closed', stateReason: 'not_planned' }, { number: 12, title: 'Vaguer', body: 'Blocked by: 01', labels: [] })
    issue(1).parts = [...[5, 6, 7, 8, 12].map((number) => `${REPO}#${number}`), `${OTHER}#9`]
    await intake.check()
    expect(why()).toEqual([
      "#5: It doesn't say what it waits for",
      `#6: stranger wrote it, and can't write to ${REPO}. If you want it built, open an issue of your own with that text`,
      '#7: It has sub-issues of its own, and Kiln reads only one level',
      '#8: It says it is blocked by "#1". That is the issue of the whole plan, which is never built It says it is blocked by "#10". That was closed without being done It says it is blocked by "#11". That can\'t be found',
      '#12: It says it is blocked by "01". That names no issue. Write its number, such as #12',
      `${OTHER}#9: The factory doesn't list its repository, ${OTHER}`,
    ])
    expect(JSON.stringify(plan())).not.toMatch(/evil|Secret/)
    expect(github.asked.filter((asked) => asked.startsWith(`/repos/${OTHER}`))).toEqual([])
    expect(approve).toThrow('6 tickets')
  })

  it('says so when a number in the text is no issue, and reads a line that goes on', async () => {
    issue(3).body = 'Blocked by: #2, 4'
    issue(4).body = 'Blocked by: #2 (store),\n#3'
    await intake.check()
    expect(why()).toEqual(['#3: It says it is blocked by "4". That names no issue. Write its number, such as #12'])
    expect(plan().tickets[2]?.blockedBy).toEqual([`github:${REPO}#2`, `github:${REPO}#3`])
  })

  it('follows the issues, asks once the plan runs, and lets begun work be', async () => {
    await intake.check()
    issue(2).title = 'Store it'
    await intake.check()
    expect(plan().tickets[0]?.title).toBe('Store it')
    approve()
    k.store.record(task(2).id, { state: 'waiting', factoryVersion: 'v' })

    // Changes to begun work, and closing it, are no question.
    Object.assign(issue(2), { body: 'Blocked by: None\n\n- [x] ticked', state: 'closed' })
    issue(1).parts!.reverse()
    await intake.check()
    expect(plan().next).toBeUndefined()

    github.repos[REPO]!.push({ number: 5, title: 'New', body: 'Blocked by #4', labels: ['ready'] })
    issue(1).parts!.push(`${REPO}#5`)
    Object.assign(issue(3), { state: 'closed' })
    await intake.check()
    await intake.check()
    expect(k.store.list()).toHaveLength(3)
    takeOverChanges(plan().id, { seen: plan().next!.at, by: 'lawrence' }, k)
    expect(task(3).state).toBe('cancelled')
    expect(task(4)).toMatchObject({ state: 'queued', blockedBy: [] })
    expect(task(5)).toMatchObject({ state: 'blocked', source: 'github' })
    await intake.check()
    expect(plan().next).toBeUndefined()
  })

  it('waits for an issue outside the plan until that is closed', async () => {
    github.repos[REPO]!.push({ number: 20, title: 'Outside', labels: [] })
    issue(2).body = 'Blocked by #20'
    await intake.check()
    approve()
    await intake.check()
    expect(task(2)).toMatchObject({ state: 'blocked', reason: `It waits for ${REPO}#20` })
    Object.assign(issue(20), { state: 'closed', stateReason: 'not_planned' })
    await intake.check()
    expect(task(2)).toMatchObject({ state: 'stuck', reason: expect.stringContaining('closed without being done') })
    Object.assign(issue(20), { stateReason: 'completed' })
    await intake.check()
    expect(task(2).state).toBe('queued')
    expect(plan().next).toBeUndefined()
  })

  it('waits for releases, also of issues that Kiln has no task for', async () => {
    github.repos[REPO]!.push({ number: 20, title: 'Outside', labels: [] })
    Object.assign(issue(2), { body: 'Needs release of: #20' })
    issue(3).body = 'Needs release of: #2'
    await intake.check()
    expect(plan().tickets).toMatchObject([{ needsRelease: [`github:${REPO}#20`] }, { needsRelease: [`github:${REPO}#2`], linked: ['#2'] }, {}])
    approve()
    Object.assign(issue(20), { state: 'closed', stateReason: 'completed' })
    await intake.check()
    k.runner.wake()
    expect(task(2)).toMatchObject({ state: 'blocked', reason: `It waits for the release of ${REPO}#20` })
    expect(plan().next).toBeUndefined()
    const [release] = releasesIn(plan(), k.store)
    expect(release).toEqual({ key: `github:${REPO}#20`, title: `${REPO}#20`, behind: [task(2).dedupeKey] })
    answerRelease(plan().id, { blocker: release!.key, by: 'lawrence' }, k)
    expect(task(2).state).toBe('queued')
    await intake.check()
    expect(plan().next).toBeUndefined()
  })

  it('asks for the release of an issue that was closed before', async () => {
    github.repos[REPO]!.push({ number: 20, title: 'Outside', labels: [], state: 'closed', stateReason: 'completed' })
    issue(2).body = 'Needs release of: #20'
    await intake.check()
    expect(why()).toEqual([])
    approve()
    await intake.check()
    expect(releasesIn(plan(), k.store)).toHaveLength(1)
  })

  it('is taken back with the label, and a labelled part never starts while the parent is ready', async () => {
    await intake.check()
    // As when the parent couldn't be read.
    k.store.removePlan(plan().id)
    issue(1).author = 'stranger'
    await intake.check()
    expect(k.store.plans()).toEqual([])
    expect(intake.status()[0]?.skipped).toMatchObject([
      { key: `${REPO}#1`, reason: expect.stringContaining(`stranger wrote it, and can't write to ${REPO}`) },
      { key: `${REPO}#2`, reason: expect.stringContaining(`It is part of ${REPO}#1, which is handed over as a whole`) },
    ])
    issue(1).author = 'lawrence'
    await intake.check()
    expect(k.store.plans()).toHaveLength(1)
    issue(1).labels = []
    await intake.check()
    expect(k.store.plans()).toEqual([])
  })

  it('builds a part in its own repository', async () => {
    const factory = k.runner.factory()
    vi.spyOn(k.runner, 'factory').mockReturnValue({ ...factory, repositories: [...factory.repositories, OTHER] })
    issue(1).parts = [`${REPO}#2`, `${OTHER}#9`]
    github.repos[OTHER]![0]!.body = `Blocked by ${REPO}#2`
    await intake.check()
    expect(plan().tickets).toMatchObject([{ file: '#2' }, { file: `${OTHER}#9`, repo: OTHER, blockedBy: [`github:${REPO}#2`] }])
    expect(plan().tickets[0]).not.toHaveProperty('repo')
  })

  it('shows on the parent how the plan is going, and never closes it', async () => {
    intake.close()
    start(STATUS_LABELS)
    issue(1).labels = ['ready', 'mine']
    await intake.check()
    intake.start()
    await vi.waitFor(() => expect(labels(1)?.includes('needs me')).toBe(true))
    approve()
    await vi.waitFor(() => expect(labels(1)?.includes('in progress')).toBe(true))
    expect(labels(1)).toEqual(['ready', 'mine', 'in progress'])
    for (const number of [2, 3, 4]) k.store.record(task(number).id, { state: 'done' })
    await vi.waitFor(() => expect(labels(1)?.includes('done') && labels(4)?.includes('done')).toBe(true))
    expect(labels(1)).toEqual(['ready', 'mine', 'done'])
    expect(github.written.filter((written) => written.startsWith('PATCH'))).toEqual([])
  })
})
