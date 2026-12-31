// Changes to your factory that an agent suggested against a recurring problem. The page and the server both use it, so nothing here may need Node.js.
import type { TakenChange, Undo } from './effect.js'
import type { FactoryChange } from './factory/changes.js'
import type { Problem } from './problems.js'
import type { ChangedFile, Usage } from './task.js'

export interface Improvement {
  id: number
  /** The problem that it is against. */
  problem: number
  /**
   * - `writing`: an agent is at it.
   * - `ready`: it wrote a change.
   * - `repository`: the cause is in the repository, so another factory wouldn't help.
   * - `unclear`: it found nothing that would help.
   * - `failed`: there is no answer that Kiln could take.
   */
  state: 'writing' | 'ready' | 'repository' | 'unclear' | 'failed'
  by: string
  at: string
  endedAt?: string
  /** The version of your factory that it starts from. */
  base: string
  /** The changed one. */
  version?: string
  /** What the agent says about it, or why there is none. */
  why?: string
  /** The tasks with the problem that the agent knew. */
  seen: number[]
  /** The ones it wasn't told about, to test the change on. */
  kept: number[]
  tries: number
  /** The agent at work. */
  runId?: string
  /** Why Kiln didn't take the last try, for the next agent or for you. */
  refused?: string
  usage?: Usage
  /** For `repository`: what to do there, and the task that you made of it. */
  ticket?: { repo: string; title: string; text: string; task?: number }
  /** You changed its text. */
  edited?: { by: string; at: string }
  decision?: Decision
}

export interface Taken {
  what: 'taken'
  by: string
  at: string
  /** The versions of your factory without and with it. */
  before: string
  after: string
  /** You took it out of your factory again. */
  out?: { by: string; at: string }
}

/** What you said to it. */
export type Decision =
  | Taken
  | { what: 'declined'; by: string; at: string; reason: string }

/** A suggestion that waits for you. */
export interface WaitingSuggestion {
  improvement: number
  problem: Pick<Problem, 'id' | 'name'>
  /** To test it, to decide about it now that it was tested, or to make its ticket a task. */
  asks: 'test' | 'decide' | 'task'
  since: string
}

export interface ImprovementDetails {
  improvement: Improvement
  /** Your factory has changed since. */
  isOutdated?: true
  /** Why it doesn't fit into your factory as it is now. */
  misfit?: string
  /** Your factory has it already. */
  isIn?: true
  /** For one that you took over: what came of it. */
  taken?: TakenChange
  /** For one that is still in your factory. */
  undo?: Undo
  /** Why the agent doesn't start right now. */
  waitsFor?: string
  /** For `ready`: what is different, in words and by file. */
  change?: {
    /** What the lines are compared with, and what they lead to. When your factory has changed, this is yours as it is now, before and after. */
    from: string
    to: string
    changes: FactoryChange[]
    files: ChangedFile[]
    /** What the changed files say now. */
    texts: Record<string, string>
    /** It is about a stage that finds such problems. When that one looks less closely, there are fewer too. */
    changesFinder?: string[]
  }
}
