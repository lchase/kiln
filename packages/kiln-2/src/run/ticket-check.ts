import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { createRunId } from '@lchase/yak'
import type { Factory, Group, WorkStage } from '../factory/types.js'
import type { PlannedTicket, TicketCheck, TicketPlan } from '../plan.js'
import type { Task, TaskStore, Usage } from '../store.js'
import { falseClaims, missingIn } from './facts.js'
import type { SessionLimits } from './limits.js'
import type { Arrival } from './next.js'
import { stagePrompt } from './prompt.js'
import type { Repositories } from './repos.js'
import { sandboxFor } from './sandbox.js'
import { runVisit, sessionFile, type VisitOptions } from './visit.js'

/** How often an agent may correct an answer that isn't true, as in a task. */
const MAX_CORRECTIONS = 2

/** The stage that checks a ticket, when the workflow starts with it. A later one needs what comes before it. */
export function ticketStage({ workflow }: Factory): WorkStage | undefined {
  const first = (group: Group): WorkStage | undefined => {
    const [route, ...more] = group.start
    const stage = more.length === 0 ? group.stages.find(({ name }) => name === route?.to) : undefined
    if (stage?.kind === 'group') return stage.group.parallel ? undefined : first(stage.group)
    return stage?.kind === 'work' && stage.ticket ? stage : undefined
  }
  return workflow && first(workflow)
}

export interface TicketCheckerOptions extends Pick<VisitOptions, 'adapter' | 'sandbox' | 'commandsHere' | 'command'> {
  store: TaskStore
  repositories: Repositories
  /** Where the runs are kept. */
  dir: string
  /** The newest factory that has this repository. Throws when Kiln can't run it. */
  factoryFor: (repo: string, automation?: string) => Factory
  folderOf: (factory: Factory) => string
  sessions: Set<string>
  onLimits: (limits: SessionLimits, status: string) => void
  /** Called whenever a place is free again. */
  onEnd: () => void
}

/**
 * Has agents read the tickets of a plan before it starts, with the stage that
 * would check each one in its task. Nothing they do is kept but the answer.
 * Each run is saved before it starts, so a restart goes on with it.
 */
export class TicketChecker {
  readonly #opts: TicketCheckerOptions
  readonly #active = new Map<string, { runId: string; cancel: AbortController; ended: Promise<void> }>()
  #closed = false

  constructor(opts: TicketCheckerOptions) {
    this.#opts = opts
  }

  get size(): number {
    return this.#active.size
  }

  close(): void {
    this.#closed = true
  }

  async idle(): Promise<void> {
    await Promise.all([...this.#active.values()].map(({ ended }) => ended))
  }

  /** Stops what nobody waits for any more, goes on with what was running, and starts as many others as there are `places`. */
  wake(places: number): void {
    if (this.#closed) return
    const open = this.#opts.store.plans().flatMap((plan) =>
      plan.approved ? [] : plan.tickets.flatMap((ticket) => {
        const check = plan.checks?.[ticket.key]
        return check?.state === 'waiting' || check?.state === 'running' ? [{ plan, ticket, check, name: nameOf(plan, ticket) }] : []
      }),
    )
    for (const [name, { runId, cancel }] of this.#active) {
      if (!open.some((one) => one.name === name && one.check.state === 'running' && one.check.runId === runId)) cancel.abort()
    }
    let left = places
    for (const { plan, ticket, check, name } of open.sort((a, b) => Number(b.check.state === 'running') - Number(a.check.state === 'running'))) {
      if (this.#active.has(name)) continue
      if (check.state === 'waiting' && left <= 0) return
      left -= 1
      this.#begin(plan, ticket, check)
    }
  }

  #begin(plan: TicketPlan, ticket: PlannedTicket, check: TicketCheck): void {
    const name = nameOf(plan, ticket)
    const cancel = new AbortController()
    const run = check.state === 'running' ? check : { state: 'running' as const, runId: createRunId() }
    if (check.state !== 'running') this.#opts.store.savePlanCheck(plan.id, ticket.key, run)
    const taskDir = path.join(this.#opts.dir, name)
    const ended = this.#read(plan, ticket, run, taskDir, cancel.signal)
      .catch((err: unknown): TicketCheck => ({ state: 'failed', reason: err instanceof Error ? err.message : String(err) }))
      .then((result) => {
        this.#active.delete(name)
        if (this.#closed) return
        // Nobody waits for it when the ticket was changed or the plan has started.
        if (result && !cancel.signal.aborted) this.#opts.store.savePlanCheck(plan.id, ticket.key, result, run.runId)
        if (result?.state !== 'running') rmSync(taskDir, { recursive: true, force: true })
        this.#opts.onEnd()
      })
      // Only a broken database or disk gets here. The backup check tries again.
      .catch((err: unknown) => console.error(`ticket ${name}:`, err))
    this.#active.set(name, { runId: run.runId, cancel, ended })
  }

  /** What to save. Undefined when it was stopped. */
  async #read(plan: TicketPlan, ticket: PlannedTicket, run: TicketCheck & { state: 'running' }, taskDir: string, signal: AbortSignal): Promise<TicketCheck | undefined> {
    const { repositories, sessions, factoryFor, folderOf, onLimits, adapter, sandbox, commandsHere, command } = this.#opts
    const { repo = plan.repo } = ticket
    const factory = factoryFor(repo, plan.source?.automation)
    const stage = ticketStage(factory)
    const worker = factory.workers.find(({ name }) => name === stage?.worker)
    if (!stage || !worker) throw new Error('The factory no longer starts with a stage that checks the ticket')
    const worktree = path.join(taskDir, 'worktree')
    const baseCommit = await repositories.createReading(repo, worktree, signal)
    if (this.#closed) return undefined

    const repository = factory.repositories.find(({ owner, name }) => `${owner}/${name}` === repo)
    const { runId, corrects, usage: before } = run
    const session = sessionFile({ cwd: worktree, runId, runsDir: path.join(taskDir, 'runs') })
    const task = { title: ticket.title, text: ticket.text, repo, baseCommit } as Task
    const arrival: Arrival = { corrects: corrects && { visit: stage.name, ...corrects }, note: whatComesBefore(plan, ticket, this.#opts.store) }
    sessions.add(session)
    const result = await runVisit({
      visit: `${stage.name}#1`,
      stage,
      round: 1,
      mayAsk: false,
      runId,
      // Its folder is new, so nothing was set up there.
      prompt: stagePrompt(task, worker, stage, [], arrival, false, true, repository && { ...repository, setup: undefined }, undefined, [], [], factory.automations.find(({ name }) => name === plan.source?.automation)?.prompt),
      model: worker.model,
      worktree,
      taskDir,
      adapter,
      sandbox: sandboxFor(repository, sandbox),
      commandsHere,
      command,
      factoryDir: folderOf(factory),
      signal,
    }).finally(() => sessions.delete(session))
    if (this.#closed || result.status === 'cancelled') return undefined
    if (result.limits && (result.agent || result.status === 'paused')) onLimits(result.limits, result.status)
    const usage = sum(before, result.usage)
    if (result.status === 'paused') return { state: 'waiting' }
    if (result.status === 'failed') return { state: 'failed', reason: result.reason, usage }
    if (result.status === 'asked') return { state: 'failed', reason: 'The agent asked a question instead of an answer', usage }

    const { output } = result
    const wrong = await falseClaims(stage, output, {
      ticket: `${ticket.title}\n${ticket.text}`,
      worktree,
      changed: () => repositories.changes(repo, worktree, baseCommit),
      handedOver: () => [],
      misplaced: () => repositories.misplaced(repo, worktree),
      history: [],
    })
    if (wrong.length === 0) return { state: 'done', missing: missingIn(stage, output), usage, at: new Date().toISOString() }
    const tries = (corrects?.tries ?? 0) + 1
    const reason = wrong.join('\n')
    if (tries > MAX_CORRECTIONS) return { state: 'failed', reason: `Its answer still isn't true. ${reason}`, usage }
    return { state: 'running', runId: createRunId(), corrects: { reason, output, tries }, usage }
  }
}

const nameOf = ({ id }: TicketPlan, { key }: PlannedTicket) => `${id}-${createHash('sha256').update(key).digest('hex').slice(0, 12)}`

const sum = (a: Usage | undefined, b: Usage): Usage => {
  const usd = a?.usd === undefined && b.usd === undefined ? {} : { usd: (a?.usd ?? 0) + (b.usd ?? 0) }
  return { tokens: (a?.tokens ?? 0) + b.tokens, ...usd }
}

/** Without this, an agent would miss what other tickets are going to add. */
function whatComesBefore({ tickets }: TicketPlan, { blockedBy }: PlannedTicket, store: TaskStore): string {
  const intro = 'This is a check before the work is planned to start. Only say whether the ticket is ready. Nobody builds it now.'
  const first = blockedBy.flatMap((key) => {
    const found = tickets.find((ticket) => ticket.key === key) ?? store.byKey(key)
    return found && !('refused' in found) ? [`### ${found.title}\n\n${found.text}`] : []
  })
  if (first.length === 0) return intro
  return `${intro} It starts after the work below is merged, so nothing that these tickets add is missing, even if the code doesn't have it yet:\n\n${first.join('\n\n')}`
}
