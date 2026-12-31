// Which past tasks a suggested change to your factory is tried on. The page and the server both use it, so nothing here may need Node.js.
import type { ComparisonLimits, Took } from './comparisons.js'
import type { Improvement } from './improvements.js'
import type { Problem } from './problems.js'

export interface TestCandidate extends Took {
  id: number
  title: string
  repo: string
  endedAt: string
  /** How often something went wrong in it. */
  setbacks: number
  /** The agent that wrote the suggestion had read about it, so a good result says less. */
  isKnown?: true
  /** Kiln would take it. */
  isPicked?: true
}

/** What you see before a test starts. */
export interface TestPlan {
  improvement: Pick<Improvement, 'id' | 'version'>
  problem: Pick<Problem, 'id' | 'name' | 'description'>
  /** Finished tasks that had the problem, the most useful first. */
  had: TestCandidate[]
  /** Finished tasks in which it didn't come up. They show whether the change does harm. */
  fine: TestCandidate[]
}

/** What to try it on. */
export interface NewTest {
  /** The version of the suggestion that you looked at. */
  version: string
  tasks: number[]
  times: number
  limits: ComparisonLimits
}

/** How many of each kind Kiln would take. With fewer, even a big difference is hard to tell from chance. */
export const WANTED = 3
export const DEFAULT_TIMES = 2

/** What the test lacks, in a sentence. Undefined when it has enough. */
export function missingLabel(had: number, fine: number): string | undefined {
  const count = (number: number) => (number === 1 ? '1 more finished task' : `${number} more finished tasks`)
  const lacks = [...(had < WANTED ? [`${count(WANTED - had)} with the problem`] : []), ...(fine < WANTED ? [`${count(WANTED - fine)} without it`] : [])]
  return lacks.length > 0 ? `For a test that can tell more, it lacks ${lacks.join(' and ')}.` : undefined
}
