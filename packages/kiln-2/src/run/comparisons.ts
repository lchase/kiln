import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRunId } from '@lchase/yak'
import {
  expect, isOver, MAX_TIMES, orderOf, runsIn, whyLimited,
  type Comparison, type ComparisonLimits, type TestOf, type ComparisonNow, type ComparisonPreview, type ComparisonRun, type Judgment, type Setup, type TakeOver, type Took,
} from '../comparisons.js'
import type { WorkStage } from '../factory/types.js'
import type { PastTask } from '../past-tasks.js'
import { findingsOf } from '../problems.js'
import { hasEnded, type Task, type TaskStore, type Usage } from '../store.js'
import { describe } from './grouping.js'
import { judgePrompt, judgeStage, JUDGE_MODEL, judgmentIn, problemIn, problemPrompt, problemStage, whatIsMissing } from './judge.js'
import { SetRefusedError } from './past.js'
import type { PickedFactory, Reruns } from './reruns.js'
import type { TaskRunner } from './runner.js'

/** An agent can fail for reasons that have nothing to do with what it judges. */
const MAX_TRIES = 2

export interface ComparisonsOptions {
  /** The one with the reruns. */
  store: TaskStore
  ownStore: TaskStore
  /** Runs your own tasks, and has your sets. */
  own: TaskRunner
  reruns: Reruns
  home: string
}

/** What to compare. */
export interface NewComparison {
  set: number
  setups: [PickedFactory, PickedFactory]
  times: number
  limits: ComparisonLimits
  test?: TestOf
}

/** What the history of a run tells. */
interface Facts extends Pick<ComparisonRun, 'usage' | 'questions' | 'totalMs'> {
  costs: { at: string; usage: Usage }[]
}
type Run = ComparisonRun & Facts

/**
 * Has two factories do the tasks of a set, several times each, and judges what comes out. All that it knows is in the
 * database: which runs there are and what became of them. So after a stop it goes on with whatever is missing.
 */
export class Comparisons {
  readonly #opts: ComparisonsOptions
  /** The runs that are being judged, by the number of the rerun. */
  readonly #judging = new Map<number, Promise<void>>()
  /** Nothing about a run changes once it has ended. */
  readonly #facts = new Map<number, Facts>()
  #closed = false

  constructor(opts: ComparisonsOptions) {
    this.#opts = opts
  }

  get atWork(): number {
    return this.#judging.size
  }

  close(): void {
    this.#closed = true
  }

  async idle(): Promise<void> {
    while (this.#judging.size > 0) await Promise.all(this.#judging.values())
  }

  /** Whether one that isn't over needs the code of this past task. */
  needs(task: number): boolean {
    return this.#opts.store.comparisons().some(({ tasks, endedAt }) => endedAt === undefined && tasks.some(({ id }) => id === task))
  }

  /** Newest first. */
  list(): ComparisonNow[] {
    return this.#opts.store.comparisons().toReversed().map((comparison) => this.#now(comparison))
  }

  /** What differs, and what it will probably take. Throws `SetRefusedError` when it can't be. */
  async preview(set: number, picked: [PickedFactory, PickedFactory]): Promise<ComparisonPreview> {
    const { setups, tasks } = await this.#read(set, picked)
    const { changes, files } = (await this.#opts.reruns.runner.versionChange(setups[0].version, setups[1].version))!
    const once = expect(tasks.map(({ id }) => this.took(id)), 2)
    return { setups, changes, files, ...(once ? { once } : {}) }
  }

  async add({ set, setups: picked, times, limits, test }: NewComparison): Promise<number> {
    if (!Number.isInteger(times) || times < 1 || times > MAX_TIMES) throw new SetRefusedError(`Each task can run 1 to ${MAX_TIMES} times on each factory`)
    const { name, setups, tasks } = await this.#read(set, picked)
    const id = this.#opts.store.addComparison({ set: { id: set, name }, tasks, setups, times, limits, ...(test ? { test } : {}) })
    this.#opts.own.wake()
    return id
  }

  /** Starts nothing new. What is at work goes on to its end. False when there is no such comparison. */
  stop(id: number): boolean {
    return this.#change(id, (comparison) => ({ ...comparison, stopped: comparison.stopped ?? { at: new Date().toISOString() } }))
  }

  /** Goes on, perhaps with other limits. */
  goOn(id: number, limits?: ComparisonLimits): boolean {
    const isChanged = this.#change(id, ({ stopped, ...comparison }) => ({ ...comparison, ...(limits ? { limits } : {}), ...(stopped?.reason !== undefined ? { isTrusted: true as const } : {}) }))
    if (isChanged) this.#opts.own.wake()
    return isChanged
  }

  /** Has every task run this many times instead, also when all was done. False when there is no such comparison. */
  runMore(id: number, times: number): boolean {
    const { store, own, ownStore } = this.#opts
    const comparison = store.comparisons().find((one) => one.id === id)
    if (!comparison) return false
    if (!Number.isInteger(times) || times <= comparison.times || times > MAX_TIMES) throw new SetRefusedError(`Each task ran ${comparison.times} times on each factory, so it can only be more, up to ${MAX_TIMES}`)
    // Until it is over, a comparison keeps the code of its tasks. After that, only a set does.
    const gone = comparison.endedAt === undefined ? [] : comparison.tasks.filter((task) => ownStore.setsWith(task.id).length === 0)
    if (gone.length > 0) throw new SetRefusedError(`Add these tasks to a set again first, because Kiln no longer keeps their code: ${gone.map(({ title }) => title).join('; ')}`)
    const { endedAt: _, stopped: __, ...rest } = comparison
    store.changeComparison({ ...rest, times })
    own.wake()
    return true
  }

  /** What would change in your factory folder. Undefined when there is no such comparison. */
  async lookAtTakeOver(id: number, index: 0 | 1): Promise<TakeOver | undefined> {
    const { store, reruns } = this.#opts
    const setup = store.comparisons().find((one) => one.id === id)?.setups[index]
    if (!setup) return undefined
    const { factory, folder } = await reruns.pick({})
    const between = await reruns.runner.versionChange(factory.version, setup.version)
    if (!between) throw new SetRefusedError(`Kiln has no copy of version ${setup.version} any more`)
    return { setup, yours: { version: factory.version, folder }, ...between }
  }

  /** Puts it in your factory folder. */
  async takeOver(id: number, index: 0 | 1, seen: string): Promise<boolean> {
    const { setups, test } = this.#opts.store.comparisons().find((one) => one.id === id) ?? {}
    const setup = setups?.[index]
    if (!setup) return false
    // It would undo what you changed since, and nobody would know what became of the suggestion.
    if (test) throw new SetRefusedError('This is a test of a suggested change. Take the change over on the page of the problem')
    await this.#opts.reruns.takeOver(setup.version, seen)
    return true
  }

  /** Judges what has ended, and starts what is missing, as far as there are places and nothing speaks against it. */
  wake(): void {
    if (this.#closed) return
    const { store, own, reruns } = this.#opts
    for (const comparison of store.comparisons()) {
      if (comparison.endedAt !== undefined) continue
      const runs = this.#runsOf(comparison)
      if (runs.length === runsIn(comparison) && runs.every(isOver)) {
        store.changeComparison({ ...comparison, endedAt: new Date().toISOString() })
        own.past.release(comparison.tasks).catch((err: unknown) => console.error('cleaning up after a comparison:', err))
        continue
      }
      // One that was at work when Kiln stopped already has its place.
      for (const run of runs) if (run.judgment?.state === 'running' && !this.#judging.has(run.rerun)) this.#judge(comparison, run)
      if (comparison.stopped || this.#whyLimited(comparison, runs) !== undefined) continue
      for (const run of runs) {
        if (run.state !== 'done' || (run.judgment && run.judgment.state !== 'waiting')) continue
        if (!reruns.hasRoom) return
        this.#judge(comparison, run)
      }
      const order = orderOf(comparison)
      // Alone, so that a mistake shows before all the others start.
      const first = order.slice(0, 2).map((wanted) => runs.find((run) => isSame(run, wanted)))
      const broken = first.find((run) => run && run.state !== 'done' && hasEnded(run.state))
      if (broken && !comparison.isTrusted) {
        store.changeComparison({ ...comparison, stopped: { at: new Date().toISOString(), reason: `The first run on ${comparison.setups[broken.setup].folder} ${broken.state === 'cancelled' ? 'was cancelled' : 'failed'}, so the others may do the same.${broken.reason ? ` ${broken.reason}` : ''}` } })
        continue
      }
      const areFirstOver = first.every((run) => run && hasEnded(run.state))
      for (const wanted of order) {
        if (runs.some((run) => isSame(run, wanted))) continue
        if (!areFirstOver && runs.some(({ state }) => !hasEnded(state))) break
        // Only as many as can start, so that the limits count for each of them.
        if (!reruns.hasRoom || reruns.store.inState('queued').length > 0) return
        const past = comparison.tasks.find(({ id }) => id === wanted.task)!
        reruns.queue(past, comparison.setups[wanted.setup], { id: comparison.id, setup: wanted.setup, time: wanted.time })
        reruns.runner.wake()
        if (!areFirstOver) break
      }
    }
  }

  async #read(set: number, picked: [PickedFactory, PickedFactory]): Promise<{ name: string; setups: [Setup, Setup]; tasks: PastTask[] }> {
    const { own, reruns } = this.#opts
    const found = (await own.past.list()).find(({ id }) => id === set)
    if (!found) throw new SetRefusedError(`There is no set ${set}`)
    if (found.tasks.length === 0) throw new SetRefusedError('The set is empty')
    const broken = found.tasks.filter(({ problem }) => problem)
    if (broken.length > 0) throw new SetRefusedError(`Take out what can't be run first: ${broken.map(({ title, problem }) => `${title} (${problem})`).join('; ')}`)
    const tasks = found.tasks.map(({ problem: _, undone: __, ...task }) => task)
    const setups: Setup[] = []
    for (const one of picked) {
      const { factory, folder } = await reruns.pick(one)
      for (const task of tasks) {
        try {
          reruns.check(factory, task)
        } catch (err) {
          throw new SetRefusedError(`${folder} can't do “${task.title}”. ${(err as Error).message}`)
        }
      }
      setups.push({ version: factory.version, folder })
    }
    if (setups[0]!.version === setups[1]!.version) throw new SetRefusedError('Both are the same factory, so there is nothing to compare')
    return { name: found.name, setups: setups as [Setup, Setup], tasks }
  }

  #change(id: number, change: (comparison: Comparison) => Comparison): boolean {
    const comparison = this.#opts.store.comparisons().find((one) => one.id === id)
    if (comparison) this.#opts.store.changeComparison(change(comparison))
    return comparison !== undefined
  }

  /** What a task took when it was yours. */
  took(id: number): Took {
    const record = this.#opts.ownStore.recordOf(id)
    // With an unknown part, it would look cheaper than it was.
    return record ? { ms: record.workMs, ...(record.unknownCosts === 0 && record.usage.usd !== undefined ? { usd: record.usage.usd } : {}) } : {}
  }

  #runsOf({ id }: Comparison): Run[] {
    const { store } = this.#opts
    return store.list().flatMap((task) => {
      const about = task.rerun
      if (about?.comparison?.id !== id) return []
      const judgment = store.judgmentOf(task.id)
      return [{ ...about.comparison, rerun: task.id, task: about.of, state: task.state, reason: task.reason, ...this.#factsOf(task), ...(judgment ? { judgment } : {}) }]
    })
  }

  #factsOf({ id, state }: Task): Facts {
    const known = this.#facts.get(id)
    if (known) return known
    const { store } = this.#opts
    const history = store.history(id)
    const record = store.recordOf(id)
    const costs = history.flatMap((entry) => ('usage' in entry && entry.usage ? [{ at: entry.at, usage: entry.usage }] : []))
    const facts = { costs, usage: sum(costs.map(({ usage }) => usage)), questions: history.filter(({ type }) => type === 'question.asked').length, ...(record ? { totalMs: record.totalMs } : {}) }
    if (hasEnded(state)) this.#facts.set(id, facts)
    return facts
  }

  #whyLimited({ limits }: Comparison, runs: Run[]): string | undefined {
    const midnight = new Date().setHours(0, 0, 0, 0)
    const costs = runs.flatMap(({ costs: own, judgment }) => [...own, ...(judgment?.state === 'done' && judgment.usage ? [{ at: judgment.at, usage: judgment.usage }] : [])])
    return whyLimited(limits, this.#opts.own.planLimits(), sum(costs.filter(({ at }) => Date.parse(at) >= midnight).map(({ usage }) => usage)).usd ?? 0)
  }

  #now(comparison: Comparison): ComparisonNow {
    const runs = this.#runsOf(comparison)
    const isDone = comparison.endedAt !== undefined
    const waitsFor = isDone || comparison.stopped ? undefined : this.#whyLimited(comparison, runs)
    const missing = runsIn(comparison) - runs.length
    // What the runs here took says more than what the task took once.
    const took = comparison.tasks.map(({ id }): Took => {
      const known = runs.filter(({ task, state, usage }) => task === id && hasEnded(state) && usage.usd !== undefined)
      if (known.length === 0) return this.took(id)
      return { usd: known.reduce((all, { usage }) => all + usage.usd!, 0) / known.length, ms: known.reduce((all, { totalMs = 0 }) => all + totalMs, 0) / known.length }
    })
    const left = missing > 0 ? expect(took, missing / comparison.tasks.length) : undefined
    return {
      ...comparison,
      tasks: comparison.tasks.map(({ id, title, repo, start }) => ({ id, title, repo, start })),
      changes: this.#opts.reruns.runner.changesBetween(comparison.setups[0].version, comparison.setups[1].version) ?? [],
      runs: runs.map(({ costs: _, ...run }) => run),
      status: isDone ? 'done' : comparison.stopped ? 'stopped' : waitsFor !== undefined ? 'limited' : 'running',
      ...(waitsFor !== undefined ? { waitsFor } : {}),
      spent: sum(runs.flatMap(({ usage, judgment }) => [usage, judgment?.state === 'done' ? judgment.usage : undefined])),
      ...(left ? { left } : {}),
    }
  }

  #judge(comparison: Comparison, { rerun, judgment }: ComparisonRun): void {
    const { store, own } = this.#opts
    const save = (result: Judgment) => {
      if (!this.#closed) store.saveJudgment(rerun, result)
    }
    const run = judgment?.state === 'running' ? judgment : { state: 'running' as const, runId: createRunId(), ...(comparison.test ? { problemRunId: createRunId() } : {}), tries: (judgment?.state === 'waiting' ? judgment.tries : 0) + 1 }
    save(run)
    const folder = path.join(this.#opts.home, 'tasks', String(rerun), 'judge')
    const ended = this.#look(comparison, store.get(rerun)!, run, folder)
      .then(
        // A limit in the way is no try.
        (result): Judgment => (result === 'paused' ? { state: 'waiting', tries: run.tries - 1 } : result),
        (err: unknown): Judgment => (run.tries < MAX_TRIES ? { state: 'waiting', tries: run.tries } : { state: 'failed', reason: err instanceof Error ? err.message : String(err) }),
      )
      .then((result) => {
        if (this.#closed) return
        save(result)
        rmSync(folder, { recursive: true, force: true })
        this.#judging.delete(rerun)
        own.wake()
      })
      .catch((err: unknown) => {
        this.#judging.delete(rerun)
        console.error(`judging run ${rerun}:`, err)
      })
    this.#judging.set(rerun, ended)
  }

  async #look({ tasks, setups, test }: Comparison, task: Task, { runId, problemRunId }: Extract<Judgment, { state: 'running' }>, folder: string): Promise<Judgment | 'paused'> {
    const { store, own, reruns } = this.#opts
    const { runner } = reruns
    const { files } = await runner.changesOf(task)
    const missing = whatIsMissing(store.history(task.id), runner.stagesOf(task), files)
    const byKiln = missing === undefined ? undefined : { isGood: false, reason: missing, byKiln: true as const }
    if (byKiln && (!test || files.length === 0)) return { state: 'done', ...byKiln, at: new Date().toISOString() }

    const past = tasks.find(({ id }) => id === task.rerun!.of)!
    const signal = new AbortController().signal
    const worktree = path.join(folder, 'worktree')
    const changes = path.join(folder, 'changes')
    const evidence = path.join(folder, 'evidence')
    // After a stop, the agent can still be at work in it.
    if (!existsSync(changes) || (test && !existsSync(evidence))) {
      rmSync(folder, { recursive: true, force: true })
      const result = await runner.copyForJudge(task, worktree, signal)
      const merged = await own.past.diffOf(past)
      mkdirSync(changes, { recursive: true })
      writeFileSync(path.join(changes, 'result.diff'), result)
      writeFileSync(path.join(changes, 'merged.diff'), merged)
      if (test) {
        // The agent that looks for the problem isn't to see what was merged, or it would find differences instead.
        const own = store.setbacks().filter((setback) => setback.task === task.id).flatMap(findingsOf)
        mkdirSync(evidence, { recursive: true })
        writeFileSync(path.join(evidence, 'result.diff'), result)
        writeFileSync(path.join(evidence, 'went-wrong.md'), store.clean(own.map((finding) => describe(finding)).join('\n\n---\n\n') || 'Nothing. All went through at once.\n'))
      }
    }
    const { repo } = task
    const ask = async (stage: WorkStage, id: string, prompt: string, dir: string) => {
      const answer = await runner.runAgent({
        visit: `${stage.name}#1`,
        stage,
        round: 1,
        mayAsk: false,
        runId: id,
        prompt,
        model: JUDGE_MODEL,
        // It needs none of its files.
        factoryDir: folder,
        worktree,
        taskDir: folder,
        readDirs: [dir],
        // The same sandbox for both, whichever made the result.
        repository: reruns.factory(setups[0].version)?.repositories.find(({ owner, name }) => `${owner}/${name}` === repo),
        signal,
      })
      if (answer.status === 'paused') return 'paused'
      if (answer.status !== 'finished') throw new Error(answer.status === 'failed' ? answer.reason : 'The agent stopped without an answer')
      return answer
    }
    // Once an agent has answered, asking for the same run again only reads its answer.
    const judged = byKiln ? undefined : await ask(judgeStage, runId, judgePrompt(past, changes), changes)
    if (judged === 'paused') return 'paused'
    const looked = test ? await ask(problemStage, problemRunId!, problemPrompt(test.problem, past, evidence), evidence) : undefined
    if (looked === 'paused') return 'paused'
    const usages = [judged?.usage, looked?.usage].filter((usage) => usage !== undefined)
    return {
      state: 'done',
      ...(judged ? judgmentIn(judged.output) : byKiln!),
      at: new Date().toISOString(),
      ...(usages.length > 0 ? { usage: sum(usages) } : {}),
      ...(looked ? { problem: problemIn(looked.output) } : {}),
    }
  }
}

const isSame = (run: Pick<ComparisonRun, 'task' | 'setup' | 'time'>, wanted: Pick<ComparisonRun, 'task' | 'setup' | 'time'>) => run.task === wanted.task && run.setup === wanted.setup && run.time === wanted.time

function sum(all: (Usage | undefined)[]): Usage {
  const known = all.filter((usage) => usage !== undefined)
  const usd = known.flatMap((usage) => usage.usd ?? [])
  return { tokens: known.reduce((total, { tokens }) => total + tokens, 0), ...(usd.length > 0 ? { usd: usd.reduce((total, value) => total + value, 0) } : {}) }
}
