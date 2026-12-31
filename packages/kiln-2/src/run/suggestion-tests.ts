import type { WaitingSuggestion } from '../improvements.js'
import { MAX_SET_NAME, undoneOf, whyNotKept } from '../past-tasks.js'
import { findingsOf } from '../problems.js'
import type { TaskStore } from '../store.js'
import { WANTED, type NewTest, type TestCandidate, type TestPlan } from '../suggestion-tests.js'
import type { Comparisons } from './comparisons.js'
import { SetRefusedError } from './past.js'
import type { TaskRunner } from './runner.js'

export interface SuggestionTestsOptions {
  /** The one with your own tasks. */
  store: TaskStore
  own: TaskRunner
  comparisons: Comparisons
}

/**
 * Tries a suggested change on past tasks: some that had the problem, and some that went well. It is a comparison like any other,
 * of the factory that the suggestion started from with the changed one, in which an agent also looks for the problem.
 */
export class SuggestionTests {
  constructor(private readonly opts: SuggestionTestsOptions) {}

  /** What it can be tried on. Undefined when there is no such suggestion. */
  plan(id: number): TestPlan | undefined {
    const { store, own, comparisons } = this.opts
    const improvement = store.improvements().find((one) => one.id === id)
    if (!improvement) return undefined
    if (improvement.state !== 'ready' || improvement.version === undefined || improvement.decision) throw new SetRefusedError('There is no change to test')
    const problem = store.problems().find((one) => one.id === improvement.problem)
    if (!problem) throw new SetRefusedError('The problem is gone')
    const placed = store.placedFindings()
    const setbacks = store.setbacks()
    const withIt = new Set(setbacks.flatMap(findingsOf).flatMap(({ key, setback }) => (placed.get(key)?.problem === problem.id ? [setback.task] : [])))
    const repositories = new Set(own.factory().repositories)
    const tasks = store.finished().filter(({ id: task, repo, record }) => {
      if (record.result !== 'merged' || !repositories.has(repo)) return false
      const history = store.history(task)
      return whyNotKept(store.get(task)!, history) === undefined && (withIt.has(task) || undoneOf(history) === undefined)
    })
    const kindOf = ({ repo, automation }: { repo: string; automation?: string }) => `${repo} ${automation ?? ''}`
    const kinds = new Set(tasks.filter((task) => withIt.has(task.id)).map(kindOf))
    const candidates = tasks
      .map((task) => ({
        isAlike: kinds.has(kindOf(task)),
        candidate: {
          id: task.id, title: task.title, repo: task.repo, endedAt: task.record.endedAt,
          setbacks: setbacks.filter((setback) => setback.task === task.id).length,
          ...comparisons.took(task.id),
          ...(improvement.seen.includes(task.id) ? { isKnown: true as const } : {}),
        } satisfies TestCandidate,
      }))
      .sort((a, b) => b.candidate.endedAt.localeCompare(a.candidate.endedAt))
    const pick = (some: TestCandidate[]) => some.map((one, index): TestCandidate => (index < WANTED ? { ...one, isPicked: true } : one))
    const had = candidates.filter(({ candidate }) => withIt.has(candidate.id)).map(({ candidate }) => candidate)
    const fine = candidates.filter(({ candidate }) => !withIt.has(candidate.id))
    return {
      improvement: { id, version: improvement.version },
      problem: { id: problem.id, name: problem.name, description: problem.description },
      had: pick(had.sort((a, b) => Number(a.isKnown ?? false) - Number(b.isKnown ?? false))),
      // Work of the same kind says the most, and of that what went through without a hitch.
      fine: pick(fine.sort((a, b) => Number(b.isAlike) - Number(a.isAlike) || a.candidate.setbacks - b.candidate.setbacks).map(({ candidate }) => candidate)),
    }
  }

  /** Starts it, and gives the number of the comparison. */
  async start(id: number, { version, tasks, times, limits }: NewTest): Promise<number> {
    const { store, own, comparisons } = this.opts
    const plan = this.plan(id)
    if (!plan) throw new SetRefusedError(`There is no suggestion ${id}`)
    if (plan.improvement.version !== version) throw new SetRefusedError('The text of the suggestion has changed since you looked. Load the page again')
    if (comparisons.list().some(({ test, setups, status }) => test?.improvement === id && setups[1].version === version && status !== 'done')) throw new SetRefusedError('A test of this suggestion is still going on')
    const wanted = [...new Set(tasks)]
    const unknown = wanted.filter((task) => ![...plan.had, ...plan.fine].some((one) => one.id === task))
    if (unknown.length > 0) throw new SetRefusedError(`These tasks can't be done again: ${unknown.join(', ')}`)
    const had = plan.had.map((one) => one.id).filter((task) => wanted.includes(task))
    if (had.length === 0) throw new SetRefusedError('Pick at least one task that had the problem, or the test can\'t show whether it comes up less')
    const { base } = store.improvements().find((one) => one.id === id)!
    // The set stays, so that you can run more, and see what it was tried on.
    const set = own.past.create(this.#freeName(plan.problem.name))
    try {
      const refused = await own.past.add(set, wanted)
      if (refused.length > 0) throw new SetRefusedError(`Pick others for these: ${refused.map(({ title, why }) => `${title} (${why})`).join('; ')}`)
      return await comparisons.add({ set, setups: [{ suggested: base }, { suggested: version }], times, limits, test: { improvement: id, problem: plan.problem, had } })
    } catch (err) {
      await own.past.remove(set)
      throw err
    }
  }

  /** The newest suggestion against each problem that needs you. One that is being tested doesn't. */
  waiting(): WaitingSuggestion[] {
    const { store, comparisons } = this.opts
    const newest = new Map(store.improvements().map((one) => [one.problem, one]))
    const open = [...newest.values()].filter(({ state, decision, ticket }) => !decision && (state === 'ready' || (state === 'repository' && ticket && ticket.task === undefined)))
    if (open.length === 0) return []
    const problems = new Map(store.problems().map((one) => [one.id, one]))
    const all = comparisons.list()
    return open.flatMap(({ id, problem: of, state, version, at, endedAt = at, edited }): WaitingSuggestion[] => {
      const problem = problems.get(of)
      const tests = all.filter(({ test, setups }) => test?.improvement === id && setups[1].version === version)
      if (!problem || problem.isNone || tests.some(({ status }) => status === 'running' || status === 'limited')) return []
      return [{
        improvement: id,
        problem: { id: of, name: problem.name },
        asks: state === 'repository' ? 'task' : tests.length > 0 ? 'decide' : 'test',
        since: [endedAt, edited?.at ?? '', ...tests.map((one) => one.endedAt ?? one.stopped?.at ?? '')].sort().at(-1)!,
      }]
    })
  }

  /** Once you have decided, a test that still runs is only a cost. */
  stop(id: number): void {
    const { comparisons } = this.opts
    for (const { id: comparison, test, status } of comparisons.list()) if (test?.improvement === id && status !== 'done') comparisons.stop(comparison)
  }

  #freeName(problem: string): string {
    const names = new Set(this.opts.store.sets().map(({ name }) => name.toLowerCase()))
    for (let n = 1; ; n++) {
      const end = n === 1 ? '' : ` (${n})`
      const name = `${`Test: ${problem}`.slice(0, MAX_SET_NAME - end.length).trimEnd()}${end}`
      if (!names.has(name.toLowerCase())) return name
    }
  }
}
