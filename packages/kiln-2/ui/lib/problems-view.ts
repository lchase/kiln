// How the pages about recurring problems read. No React in here, so tests can call it directly.
import type { Share, TakenChange } from '../../src/effect.js'
import { QUIET_AFTER_DAYS, TASKS_FOR_PATTERN, type ProblemsNow, type ShownProblem, type Standing } from '../../src/problems.js'
import type { Improvement } from '../../src/improvements.js'
import { costLabel, waitLabel, whenLabel } from '@/lib/task-view'

const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`

/** Such as `5 times in 3 tasks · last Dec 3 · waited 12m for you`. */
export const aboutProblem = ({ times, tasks, last, waitedMs }: ShownProblem, now: Date): string =>
  [`${times === 1 ? 'Once' : count(times, 'time')} in ${count(tasks.length, 'task')}`, `last ${whenLabel(last, now)}`, ...(waitedMs !== undefined ? [`waited ${waitLabel(waitedMs)} for you`] : [])].join(' · ')

/** The parts of the page below the first one, which is about those that come up often. */
export const FOLDS: [Standing, string, string][] = [
  ['few', 'Too seldom to tell', `These came up in fewer than ${TASKS_FOR_PATTERN} different tasks so far, which may be chance.`],
  ['quiet', "Haven't come up lately", `Not in the last ${QUIET_AFTER_DAYS} days, although there was work.`],
  ['none', 'No problem, as you said', 'What is like them joins them and stays out of the way.'],
]

/** Says that there is no pattern to see. Undefined when there is one. */
export function noPatternLabel({ problems, left, ended }: ProblemsNow): string | undefined {
  if (problems.some(({ standing }) => standing === 'often')) return undefined
  if (ended < TASKS_FOR_PATTERN) return `${ended === 0 ? 'No task has' : `Only ${count(ended, 'task has', 'tasks have')}`} ended so far. A problem shows here once it came up in ${TASKS_FOR_PATTERN} different ones.`
  if (problems.length === 0) return left > 0 ? 'Nothing is grouped yet. An agent can read what went wrong and put together what has the same cause.' : 'Nothing went wrong in the tasks that have ended.'
  return `Nothing comes up in ${TASKS_FOR_PATTERN} different tasks${problems.some(({ standing }) => standing === 'quiet') ? ' any more' : ' yet'}. With ${count(ended, 'finished task')}, ${ended < 10 ? 'there may be too few to see a pattern' : 'no pattern shows'}.`
}

/** Such as `Suggested by an agent 9:14 AM, from 4 tasks, for $0.80. You changed it since.` */
export function aboutImprovement({ state, at, endedAt, seen, kept, usage, edited }: Improvement, now: Date): string {
  if (state === 'writing') return `Asked for ${whenLabel(at, now)}`
  const known = `from ${count(seen.length, 'task')} with the problem${kept.length > 0 ? `. It wasn't told about ${kept.length} more, to test on` : ''}`
  return `Suggested by an agent ${whenLabel(endedAt ?? at, now)}${usage ? ` for ${costLabel(usage)}` : ''}, ${known}.${edited ? ` You changed the text ${whenLabel(edited.at, now)}.` : ''}`
}

/** How the last grouping went. */
export function groupedLabel({ grouping }: ProblemsNow, now: Date): string | undefined {
  if (grouping?.state !== 'done') return undefined
  const { placed, added, endedAt, usage } = grouping
  return `Last grouped ${whenLabel(endedAt!, now)}: ${count(placed, 'finding')}, ${added === 0 ? 'no new problem' : count(added, 'new problem')}${usage ? `, for ${costLabel(usage)}` : ''}`
}

const shareLabel = ({ had, tasks }: Share) => `${had} of ${count(tasks, 'task')}`

/** Whether a change that you took over helped, with the number of tasks behind it. */
export function effectLabel({ taken: { out }, effect: { before, after, better, isClear } }: TakenChange): string {
  if (after.tasks === 0) return out ? 'No task with it ended, so nobody knows whether it helped.' : 'No task that started on it has ended yet.'
  const numbers = `The problem came up in ${shareLabel(after)} with it${before.tasks > 0 ? `, and in ${shareLabel(before)} before` : ''}.`
  if (isClear) return `${better === 'after' ? 'It helps.' : 'It came up more often since.'} ${numbers} That is hardly chance.`
  return `${numbers} ${better === undefined ? 'That shows no difference.' : `That is ${better === 'after' ? 'less' : 'more'} often, but it may be chance.`}`
}

export const ungroupedLabel = ({ effect: { ungrouped } }: TakenChange): string | undefined =>
  ungrouped === 0 ? undefined : `${count(ungrouped, 'more task')} ended since, but what went wrong there isn't grouped yet. Group new findings to count ${ungrouped === 1 ? 'it' : 'them'} too.`
