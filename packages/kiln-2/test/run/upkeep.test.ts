import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startFakeGitHub } from '../sources/fake-github.js'
import { runExample } from './example.js'

const code = (id: string) => ({ id, title: `Take out ${id}`, text: `Nothing uses ${id}.`, file: 'old.js', line: 1 })
const list = (...items: object[]) => ({ any: items.length > 0, items })
/** Passes the first time, and fails after that. */
const FLAKY = 'if [ -e .ran ]; then echo "FAIL export > works"; exit 1; fi; touch .ran'

describe('an upkeep job', () => {
  let github: Awaited<ReturnType<typeof startFakeGitHub>>
  let t: Awaited<ReturnType<typeof runExample>>
  beforeEach(async () => {
    github = await startFakeGitHub({})
  })
  afterEach(async () => {
    t.close()
    await github.close()
  })
  const start = async (automation: string, answers: Record<string, unknown[]>, checks?: string[]) => {
    t = await runExample(github, { automation, issues: [], answers, checks, inRepo: { 'old.js': 'x\n' } })
    return run(automation)
  }
  const run = async (automation: string) => {
    t.intake.runNow(automation)
    await t.runner.idle()
    return t.k.store.list().filter(({ source }) => source === 'schedule').sort((a, b) => b.id - a.id)[0]!
  }
  const pick = (id: number, count: number, picked?: string[]) => t.runner.answer(id, { approval: `dead_code#${count}/picked`, answer: 'approve', by: 'lawrence', picked })
  const refusedIn = (id: number) => t.k.store.history(id).flatMap((entry) => (entry.type === 'visit.refused' || entry.type === 'visit.failed' ? [entry.reason] : []))

  it('ends in a list, and each one that you tick becomes a task', async () => {
    const { id, state, reason } = await start('dead-code', { dead_code: [list(code('a'), code('b'), code('c'))] })
    expect([state, reason]).toEqual(['waiting', 'Which of this code should go?'])
    expect(() => pick(id, 1)).toThrow('Say in "picked"')
    expect(() => pick(id, 1, ['z'])).toThrow('The list has no z')
    expect(t.k.store.list()).toHaveLength(1)
    pick(id, 1, ['b', 'c'])
    const made = t.k.store.list().filter(({ source }) => source === 'suggestion').map(({ id }) => t.k.store.get(id))
    expect(made.map((task) => [task!.title, task!.text]).sort()).toEqual([['Take out b', 'Nothing uses b.'], ['Take out c', 'Nothing uses c.']])
    expect(t.k.store.history(id).find(({ type }) => type === 'approval.answered')).toMatchObject({ suggested: { picked: [{ id: 'b', key: `suggestion:${id}/dead_code#1/picked/2` }, { id: 'c' }], turnedDown: [{ id: 'a' }] } })
    await t.runner.idle()
    expect(t.k.store.get(id)).toMatchObject({ state: 'done', outcome: 'List gone through' })
    expect(github.pulls).toEqual([])
  }, 60_000)

  it("doesn't suggest again what you turned down, and says so to its agent", async () => {
    const { id } = await start('dead-code', { dead_code: [list(code('a'))] })
    pick(id, 1, [])
    await t.runner.idle()
    const again = await run('dead-code')
    expect(again.id).not.toBe(id)
    expect(refusedIn(again.id)[0]).toBe('"a" was turned down before, as "a". Take it out.')
    // The mock agent never changes its answer.
    expect(t.k.store.get(again.id)?.state).toBe('failed')
  }, 60_000)

  it("doesn't come to you when it finds nothing", async () => {
    const { state, id } = await start('old-docs', { old_docs: [list()] })
    expect(state).toBe('done')
    expect(t.k.store.get(id)).toMatchObject({ outcome: 'Nothing found' })
    expect(t.k.store.history(id).some(({ type }) => type === 'approval.opened')).toBe(false)
  }, 60_000)

  it('shows a flaky test by runs of the same code that end differently', async () => {
    const flaky = { id: 'export.test.ts', title: 'Fix the export test', text: 'It is flaky.', check: FLAKY, test: 'export > works' }
    const { id, state } = await start('flaky-tests', { flaky_tests: [list(flaky)] }, [FLAKY, 'true'])
    expect(state).toBe('waiting')
    const ran = t.k.store.history(id).filter((entry) => entry.type === 'checks.repeated')
    expect(ran).toHaveLength(1)
    expect(ran[0]?.type === 'checks.repeated' && ran[0].results.map(({ exitCode }) => exitCode)).toEqual([0, 0, 1, 0, 1, 0, 1, 0, 1, 0])
    t.runner.answer(id, { approval: 'flaky_tests#1/picked', answer: 'approve', by: 'lawrence', picked: ['export.test.ts'] })
    expect(t.k.store.list().map(({ id }) => t.k.store.get(id)!.text).find((text) => text.startsWith('It is flaky.'))).toContain('The test: export > works')
  }, 60_000)

  it('asks no agent when every run ends the same, whatever it would say', async () => {
    const { id, state } = await start('flaky-tests', { flaky_tests: [list({ id: 'x', title: 'X', text: 'X', check: 'false', test: 'x' })] }, ['false', 'true'])
    expect(state).toBe('done')
    expect(t.k.store.get(id)).toMatchObject({ outcome: 'Nothing found' })
    expect(t.k.store.summary(t.k.store.get(id)!).usage.tokens).toBe(0)
  }, 60_000)
})
