import type { Route, WorkStage } from '../factory/types.js'
import { FOREMAN, NEXT_STAGE, NONE } from '../task.js'

/** Whether the lead of the group has to say if this route applies. */
export const isJudged = ({ rule, otherwise, when }: Route): boolean => !rule && !otherwise && when !== undefined

/** The routes that can be chosen, each by the stage that it leads to. A second one to the same stage has a number behind it. */
export function optionsIn(routes: Route[]): { id: string; route: Route }[] {
  const judged = routes.filter(isJudged)
  return judged.map((route, index) => {
    const before = judged.slice(0, index).filter(({ to }) => to === route.to).length
    return { id: before === 0 ? route.to : `${route.to} (${before + 1})`, route }
  })
}

/** The visit in which the lead of a group chooses where the work goes. `timesTaken` says how often each route was used. */
export function choiceStage(worker: string, from: string, routes: Route[], timesTaken: (route: Route) => number): WorkStage {
  const options = optionsIn(routes)
  const fallback = routes.find(({ otherwise }) => otherwise)
  const lines = options.map(({ id, route }) => {
    const limit = route.maxVisits === undefined ? '' : ` It may be taken ${times(route.maxVisits)}${timesTaken(route) === 0 ? '' : `, and was already taken ${times(timesTaken(route))}`}.`
    return `- \`${id}\`${route.to === 'end' ? ', which ends this part of the work' : ''}: ${JSON.stringify(route.when)}${limit}`
  })
  const none = fallback
    ? `the work then goes ${fallback.to === 'end' ? 'to the end of this part' : `to \`${fallback.to}\``}`
    : 'the person this work is for then decides'
  return {
    kind: 'work',
    name: FOREMAN,
    displayName: 'Choose what comes next',
    worker,
    decides: true,
    prompt:
      `${from === 'start' ? 'This part of the work is about to start.' : `The stage \`${from}\` is done.`} Decide where the work goes next. Do none of the work itself. These are the only ways on, each with when it is the right one:\n\n${lines.join('\n')}\n\n` +
      `Go by what earlier stages produced and what the task asks for, and look at the files where that doesn't settle it. If none of these clearly applies, or you can't tell, answer \`${NONE}\`: ${none}. Don't guess.\n\n` +
      `\`${NEXT_STAGE}.reason\` says in one or two plain sentences what decided it. If you send work back, it tells that stage what to do.`,
    artifacts: [
      {
        name: NEXT_STAGE,
        file: 'the ways on',
        schema: {
          type: 'object',
          required: ['to', 'reason'],
          additionalProperties: false,
          properties: { to: { enum: [...options.map(({ id }) => id), NONE] }, reason: { type: 'string', minLength: 1, pattern: '\\S' } },
        },
      },
    ],
    checks: [],
    skills: [],
    maxQuestions: 0,
    skipsChecks: true,
    gates: [],
    to: [],
  }
}

const times = (count: number) => (count === 1 ? 'once' : `${count} times`)
