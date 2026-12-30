import { describe, expect, it } from 'vitest'
import type { Gate, Group, GroupStage, Route, Stage, WorkStage } from '../../src/factory/types.js'
import { parseRule } from '../../src/factory/rules.js'
import { nextStep, nextSteps, stagesInOrder, type NextStep } from '../../src/run/next.js'
import type { Answer, HistoryEntry } from '../../src/store.js'

const to = (name: string): Route[] => [{ to: name, otherwise: false }]
const when = (target: string, rule: string, maxVisits?: number): Route => ({ to: target, when: `When ${rule}.`, rule: parseRule(rule), maxVisits, otherwise: false })
const otherwise = (target: string): Route => ({ to: target, when: 'Anything else.', otherwise: true })
const gate = (name: string): Gate => ({ name, prompt: `${name}?`, outputs: '' })
const work = (name: string, routes: Route[], gates: Gate[] = []): WorkStage => ({ kind: 'work', name, worker: 'w', prompt: name, artifacts: [], checks: [], skills: [], maxQuestions: 3, gates, to: routes })
const group = (name: string, start: string, stages: Stage[], routes: Route[], gates: Gate[] = []): GroupStage => ({
  kind: 'group', name, gates, to: routes, group: { worker: 'lead', parallel: false, start: to(start), stages },
})
const workflow = (start: string, ...stages: Stage[]): Group => ({ worker: 'lead', parallel: false, start: to(start), stages })

it('goes through the stages of a round, each round from the start', () => {
  const main = workflow('build', work('build', to('end')))
  const round: Group = { ...workflow('fix', work('fix', to('look')), work('look', to('end'))), start: [when('fix', "entry.reason == 'checks_failed'"), otherwise('look')] }
  const events: object[] = [{ type: 'visit.started', visit: 'build#1', runId: 'r' }, { type: 'visit.finished', visit: 'build#1', output: {} }]
  const next = (...more: object[]) => {
    events.push(...more)
    const step = nextStep(main, events.map((event, index) => ({ position: index + 1, taskId: 1, at: '', ...event }) as HistoryEntry), false, round)
    return 'visit' in step ? step.visit : step.type
  }
  const done = (visit: string) => [{ type: 'visit.started', visit, runId: 'r' }, { type: 'visit.finished', visit, output: {} }]
  expect(next()).toBe('done')
  expect(next({ type: 'round.started', round: 1, commit: 'a' })).toBe('round#1/fix#1')
  expect(next(...done('round#1/fix#1'))).toBe('round#1/look#1')
  expect(next(...done('round#1/look#1'))).toBe('done')
  expect(next({ type: 'round.finished', round: 1, commit: 'b', result: 'pushed' })).toBe('done')
  expect(next({ type: 'round.started', round: 2, commit: 'b' })).toBe('round#2/fix#1')
})

/** Plays a workflow to where it stops. Stages give their outputs, and approvals their answers, one after the other. */
function play(flow: Group, outputs: Record<string, object[]>, answers: Answer[] = []) {
  const history: HistoryEntry[] = []
  const add = (event: object) => history.push({ position: history.length + 1, taskId: 1, at: '', ...event } as HistoryEntry)
  const steps: NextStep[] = []
  for (;;) {
    const step = nextStep(flow, history)
    steps.push(step)
    if (step.type === 'start') {
      add({ type: 'visit.started', visit: step.visit, runId: `run-${step.visit}` })
      expect(nextStep(flow, history)).toEqual({ ...step, type: 'running', runId: `run-${step.visit}` })
      add({ type: 'visit.finished', visit: step.visit, output: outputs[step.stage.name]?.shift() ?? {} })
    } else if (step.type === 'waiting' && answers.length > 0) {
      add({ type: 'approval.opened', ...step.approval })
      const answer = answers.shift()
      add({ type: 'approval.answered', visit: step.approval.visit, answer, by: 'me', note: answer === 'revise' ? 'Do it better.' : undefined })
    } else if (step.type === 'sync') {
      add({ type: 'main.unchanged', visit: step.visit })
    } else {
      const visits = steps.flatMap((s) => (s.type === 'start' ? [s.visit] : s.type === 'waiting' ? [s.approval.visit] : []))
      return { visits, last: step, sentBack: steps.flatMap((s) => (s.type === 'start' && s.sentBack ? [[s.visit, s.sentBack.from, s.sentBack.reason]] : [])) }
    }
  }
}
const failed = (count: number) => ({ tests: { failed: count } })

describe('the main branch, once you approved', () => {
  const log = (...events: object[]) => events.map((event, index) => ({ position: index + 1, taskId: 1, at: '', ...event }) as HistoryEntry)
  const started = (visit: string) => ({ type: 'visit.started', visit, runId: visit })
  const finished = (visit: string, commit?: string) => ({ type: 'visit.finished', visit, output: {}, commit })
  const approved = (visit: string) => ({ type: 'approval.answered', visit, answer: 'approve', by: 'me' })
  const merged = (visit: string, conflicts?: string[]) => ({ type: 'main.merged', visit, commit: 'm', base: 'n', branch: 'main', conflicts })
  const checked = (visit: string, exitCode: number) => ({ type: 'checks.finished', visit, results: [{ command: 'npm test', exitCode, output: 'Oh no' }] })
  const delivery = group('delivery', 'build', [work('build', to('end'))], to('finish'))
  const flow = workflow('delivery', delivery, work('finish', [when('delivery', "ship.answer == 'revise'", 5), otherwise('end')], [gate('ship')]))
  const until = [started('delivery#1/build#1'), finished('delivery#1/build#1', 'c'), checked('delivery#1/build#1', 0), started('finish#1'), finished('finish#1'), approved('finish#1/ship')]
  const next = (...events: object[]) => nextStep(flow, log(...until, ...events), true)

  it('is looked at before the task goes on', () => {
    expect(next()).toEqual({ type: 'sync', visit: 'finish#1/ship' })
    expect(next({ type: 'main.unchanged', visit: 'finish#1/ship' })).toEqual({ type: 'done' })
  })

  it('has the checks run again when it moved, and then the task goes on without you', () => {
    expect(next(merged('finish#1/ship'))).toEqual({ type: 'check', visit: 'finish#1/ship' })
    expect(next(merged('finish#1/ship'), checked('finish#1/ship', 0))).toEqual({ type: 'done' })
    // Without checks, or without work to check, there is nothing to wait for.
    expect(nextStep(flow, log(...until, merged('finish#1/ship')))).toEqual({ type: 'done' })
  })

  it.each([
    ['a conflict', [merged('finish#1/ship', ['src/a.ts'])], '- src/a.ts'],
    ['a failing check', [merged('finish#1/ship'), checked('finish#1/ship', 1)], '`npm test`'],
  ])('sends the work back the way of Send back after %s', (_, events, reason) => {
    expect(next(...events)).toMatchObject({ type: 'start', visit: 'delivery#2/build#1', sentBack: { reason: expect.stringContaining(reason) } })
    // What it leaves is always checked, also without a change, and then you are asked again.
    const back = [...events, started('delivery#2/build#1'), finished('delivery#2/build#1')]
    expect(next(...back)).toEqual({ type: 'check', visit: 'delivery#2/build#1' })
    expect(next(...back, checked('delivery#2/build#1', 0), started('finish#2'), finished('finish#2'))).toMatchObject({ type: 'waiting', approval: { visit: 'finish#2/ship' } })
  })

  it('can be a reason of its own on the way into a group', () => {
    const other = workflow('delivery', group('delivery', 'build', [work('build', to('end')), work('fit', to('end'))], to('finish')), flow.stages[1]!)
    const inside = (other.stages[0] as GroupStage).group
    inside.start = [when('fit', "entry.reason == 'main_moved'"), otherwise('build')]
    expect(nextStep(other, log(...until, merged('finish#1/ship', ['a'])), true)).toMatchObject({ visit: 'delivery#2/fit#1' })
  })

  it("isn't looked at for a task that went on before Kiln did this", () => {
    const plan = workflow('plan', work('plan', to('build'), [gate('ok')]), work('build', to('end')))
    expect(nextStep(plan, log(started('plan#1'), finished('plan#1'), approved('plan#1/ok'), started('build#1'), finished('build#1')))).toEqual({ type: 'done' })
  })
})

describe('a parallel group', () => {
  const reviews = group('reviews', 'a', [work('a', to('b')), work('b', to('end'), [gate('ok')])], to('end'))
  reviews.group.parallel = true
  const flow = workflow('reviews', reviews)
  const log = (...events: object[]) => events.map((event, index) => ({ position: index + 1, taskId: 1, at: '', ...event }) as HistoryEntry)
  const started = (name: string) => ({ type: 'visit.started', visit: `reviews#1/${name}`, runId: name })
  const finished = (name: string) => ({ type: 'visit.finished', visit: `reviews#1/${name}`, output: {} })

  it('starts every stage at once, and goes on when each has ended', () => {
    expect(nextSteps(flow, [])).toMatchObject([{ type: 'start', visit: 'reviews#1/a#1', aside: true }, { type: 'start', visit: 'reviews#1/b#1', aside: true }])
    const history = [started('a#1'), started('b#1'), finished('b#1')]
    expect(nextSteps(flow, log(...history))).toMatchObject([{ type: 'running', visit: 'reviews#1/a#1' }, { type: 'waiting', opened: false }])
    // What waits for you comes after what is still running.
    expect(nextStep(flow, log(...history))).toMatchObject({ type: 'running' })
    const answered = { type: 'approval.answered', visit: 'reviews#1/b#1/ok', answer: 'approve', by: 'me' }
    expect(nextSteps(flow, log(...history, finished('a#1'), answered))).toEqual([{ type: 'done' }])
  })

  it('does only the failed one again', () => {
    const failed = { type: 'visit.failed', visit: 'reviews#1/a#1', reason: 'It broke.' }
    const history = [started('a#1'), started('b#1'), failed, finished('b#1')]
    expect(nextStep(flow, log(...history))).toMatchObject({ type: 'failed', visit: 'reviews#1/a#1' })
    expect(nextSteps(flow, log(...history, { type: 'retried', visit: 'reviews#1/a#1', by: 'me' }))).toMatchObject([
      { type: 'start', visit: 'reviews#1/a#2', retryOf: { reason: 'It broke.' } },
      { type: 'waiting' },
    ])
  })
})

describe('routes', () => {
  const loop = workflow('build', work('build', to('test')), work('test', [when('build', 'tests.failed > 0', 2), otherwise('end')]))

  it('send work back until the rule no longer holds, with the reason', () => {
    const { visits, last, sentBack } = play(loop, { test: [failed(2), failed(0)] })
    expect(visits).toEqual(['build#1', 'test#1', 'build#2', 'test#2'])
    expect(sentBack).toEqual([['build#2', 'test#1', 'When tests.failed > 0.']])
    expect(last).toEqual({ type: 'done' })
  })

  describe('when the same failure comes back', () => {
    const broken = (output: string) => ({ tests: { failed: 1, output } })
    const long = workflow('build', work('build', to('test')), work('test', [when('build', 'tests.failed > 0', 5), otherwise('end')]))

    it('stop as stuck before the limit, whatever changes on every run', () => {
      const { visits, last } = play(long, { test: [broken('a.test.ts failed (12 ms) at 10:00:01'), broken('a.test.ts failed (9 ms) at 10:03:44')] })
      expect(visits).toEqual(['build#1', 'test#1', 'build#2', 'test#2'])
      expect(last).toMatchObject({ type: 'stuck', visit: 'test#2', atLimit: true, reason: expect.stringContaining('exactly the same problem again after "build" worked on it') })
    })

    it('go on for another failure, or one that they cannot tell apart', () => {
      expect(play(long, { test: [broken('a failed'), broken('b failed'), broken('a failed'), failed(0)] }).last).toEqual({ type: 'done' })
      expect(play(long, { test: [broken(' '), broken(' '), failed(0)] }).last).toEqual({ type: 'done' })
    })

    it('go on for as many rounds as you allow', () => {
      const history: HistoryEntry[] = []
      const add = (event: object) => history.push({ position: history.length + 1, taskId: 1, at: '', ...event } as HistoryEntry)
      const goOn = () => {
        for (;;) {
          const step = nextStep(long, history)
          if (step.type !== 'start') return step
          add({ type: 'visit.started', visit: step.visit, runId: step.visit })
          add({ type: 'visit.finished', visit: step.visit, output: step.stage.name === 'test' ? broken('a failed') : {} })
        }
      }
      expect(goOn()).toMatchObject({ type: 'stuck', visit: 'test#2' })
      add({ type: 'rounds.added', visit: 'test#2', rounds: 2, by: 'me' })
      expect(goOn()).toMatchObject({ type: 'stuck', visit: 'test#4', reason: expect.stringContaining('same problem') })
      add({ type: 'rounds.added', visit: 'test#4', rounds: 3, by: 'me' })
      expect(goOn()).toMatchObject({ type: 'stuck', visit: 'test#7', reason: expect.stringContaining('which is the limit') })
    })

    it('never count your own Send back', () => {
      const asks = workflow('build', work('build', [when('build', "ok.answer == 'revise'", 5), otherwise('end')], [gate('ok')]))
      expect(play(asks, {}, ['revise', 'revise', 'approve']).last).toEqual({ type: 'done' })
    })
  })

  it('stop as stuck at the limit, and never take the next route', () => {
    const { visits, last } = play(loop, { test: [failed(1), failed(1), failed(1)] })
    expect(visits).toEqual(['build#1', 'test#1', 'build#2', 'test#2', 'build#3', 'test#3'])
    expect(last).toEqual({
      type: 'stuck',
      reason: '"test" already sent the work to "build" 2 times, which is the limit, and would again: When tests.failed > 0.',
      visit: 'test#3',
      atLimit: true,
    })
  })

  it('stop as stuck when none applies', () => {
    const flow = workflow('test', work('test', [when('end', 'tests.failed == 0')]))
    expect(play(flow, { test: [failed(1)] }).last).toEqual({ type: 'stuck', reason: 'None of the routes from "test" applies', visit: 'test#1', atLimit: false })
  })

  it.each([
    ["review.verdict == 'pass'", true], ["review.verdict != 'pass'", false], ['review.score >= 3', true], ['review.score < 3', false],
    ['review.score <= 3', true], ['review.deep.ok == true', true], ["missing.verdict != 'pass'", false],
  ])('decide %s', (rule, expected) => {
    const flow = workflow('review', work('review', [when('yes', rule), otherwise('end')]), work('yes', to('end')))
    const { visits } = play(flow, { review: [{ review: { verdict: 'pass', score: 3, deep: { ok: true } } }] })
    expect(visits.includes('yes#1')).toBe(expected)
  })
})

describe('routes that the foreman decides', () => {
  const judged = (target: string, words: string, maxVisits?: number): Route => ({ to: target, when: words, maxVisits, otherwise: false })
  const chosen = (target: string, reason = 'It fits.') => ({ next_stage: { to: target, reason } })
  const test = (...routes: Route[]) => workflow('build', work('build', to('test')), work('test', [when('build', 'tests.failed > 0', 3), ...routes]), work('docs', to('end')))

  it('come after the fixed rules, and give the reason to a stage that has to do its work again', () => {
    const flow = test(judged('build', 'The code is hard to read.', 2), judged('docs', 'Users will notice.'), otherwise('end'))
    const { visits, last, sentBack } = play(flow, { test: [failed(1), failed(0), failed(0)], foreman: [chosen('build', 'Split `run` in two.'), chosen('docs')] })
    expect(visits).toEqual(['build#1', 'test#1', 'build#2', 'test#2', 'foreman#1', 'build#3', 'test#3', 'foreman#2', 'docs#1'])
    expect(sentBack).toEqual([['build#2', 'test#1', 'When tests.failed > 0.'], ['build#3', 'test#2', 'Split `run` in two.']])
    expect(last).toEqual({ type: 'done' })
  })

  it('give only the ways that the factory lists, with how often each was taken', () => {
    const history: HistoryEntry[] = []
    const add = (event: object) => history.push({ position: history.length + 1, taskId: 1, at: '', ...event } as HistoryEntry)
    for (const [visit, output] of [['build#1', {}], ['test#1', failed(0)]] as const) {
      add({ type: 'visit.started', visit, runId: visit })
      add({ type: 'visit.finished', visit, output })
    }
    const step = nextStep(test(judged('build', 'Hard to read.', 2), judged('docs', 'Users notice.'), judged('docs', 'It has no docs.')), history)
    if (step.type !== 'start') throw new Error(`it is ${step.type}`)
    expect(step).toMatchObject({ visit: 'foreman#1', aside: true, stage: { worker: 'lead', decides: true, skipsChecks: true } })
    expect(step.stage.artifacts[0]?.schema).toMatchObject({ properties: { to: { enum: ['build', 'docs', 'docs (2)', 'none'] } } })
    expect(step.stage.prompt).toContain('It may be taken 2 times.')
  })

  it('stop at their limit, and go on for as many rounds as you add', () => {
    const { visits, last } = play(test(judged('build', 'Hard to read.', 1), judged('docs', 'Users notice.')), {
      test: [failed(0), failed(0)], foreman: [chosen('build'), chosen('build', 'Still hard to read.')],
    })
    expect(visits.at(-1)).toBe('foreman#2')
    expect(last).toMatchObject({ type: 'stuck', visit: 'test#2', atLimit: true, reason: expect.stringContaining('Still hard to read.') })
  })

  it('fall back to the last route when none fits, or else come to you', () => {
    const outputs = () => ({ test: [failed(0)], foreman: [chosen('none', 'The ticket says both.')] })
    const docs = judged('docs', 'Users notice.')
    expect(play(test(docs, otherwise('end')), outputs()).last).toEqual({ type: 'done' })
    expect(play(test(docs, judged('end', 'They do not.')), outputs()).last).toEqual({
      type: 'stuck', visit: 'foreman#1', atLimit: false, reason: `The foreman couldn't tell where the work goes after "test": The ticket says both.`,
    })
  })

  it('are decided again when you ask for it, with your note', () => {
    const flow = test(judged('docs', 'Users notice.'), judged('end', 'They do not.'))
    const visit = (name: string, output: object) => [{ type: 'visit.started', visit: name, runId: name }, { type: 'visit.finished', visit: name, output }]
    const next = (...events: object[]) => nextStep(flow, [...visit('build#1', {}), ...visit('test#1', failed(0)), ...events].map((event, index) => ({ position: index + 1, taskId: 1, at: '', ...event }) as HistoryEntry))
    const stuck = [...visit('foreman#1', chosen('none')), { type: 'retried', visit: 'foreman#1', by: 'me', note: 'They do.' }]
    expect(next(...stuck)).toMatchObject({ type: 'start', visit: 'foreman#2', note: 'They do.', retryOf: { visit: 'foreman#1' } })
    expect(next(...stuck, ...visit('foreman#2', chosen('docs')))).toMatchObject({ type: 'start', visit: 'docs#1' })
    expect(next({ type: 'visit.started', visit: 'foreman#1', runId: 'a' }, { type: 'visit.paused', visit: 'foreman#1' })).toMatchObject({ visit: 'foreman#2', wasPaused: true })
    expect(next({ type: 'visit.started', visit: 'foreman#1', runId: 'a' }, { type: 'visit.failed', visit: 'foreman#1', reason: 'Oh no' })).toEqual({ type: 'failed', visit: 'foreman#1', reason: 'Oh no' })
  })

  it('can say where a group starts', () => {
    const inner: GroupStage = { ...group('delivery', 'build', [work('build', to('end')), work('docs', to('end'))], to('end')) }
    inner.group.start = [judged('docs', 'Only words change.'), otherwise('build')]
    expect(play(workflow('delivery', inner), { foreman: [chosen('docs')] }).visits).toEqual(['delivery#1/foreman#1', 'delivery#1/docs#1'])
  })
})

describe('groups', () => {
  const build = work('build', to('test'))
  const test = work('test', [when('build', 'tests.failed > 0', 1), otherwise('end')])

  it('run inside each other, and their routes read what is made inside', () => {
    const checks = group('checks', 'review', [work('review', to('end'))], [when('build', "review.verdict == 'changes'", 3), otherwise('end')])
    const flow = workflow('delivery', group('delivery', 'build', [work('build', to('checks')), checks], to('finish')), work('finish', to('end')))
    const { visits, sentBack } = play(flow, { review: [{ review: { verdict: 'changes' } }, { review: { verdict: 'pass' } }] })
    expect(visits).toEqual(['delivery#1/build#1', 'delivery#1/checks#1/review#1', 'delivery#1/build#2', 'delivery#1/checks#2/review#1', 'finish#1'])
    expect(sentBack).toEqual([['delivery#1/build#2', 'delivery#1/checks#1', "When review.verdict == 'changes'."]])
  })

  it('count their limits from zero each time the task enters them', () => {
    const finish = work('finish', [when('delivery', "ok.answer == 'revise'", 1), otherwise('end')], [gate('ok')])
    const flow = workflow('delivery', group('delivery', 'build', [build, test], to('finish')), finish)
    const outputs = () => ({ test: [failed(1), failed(0), failed(1), failed(0)] })
    const { visits, last, sentBack } = play(flow, outputs(), ['revise', 'approve'])
    expect(visits.slice(4)).toEqual(['finish#1', 'finish#1/ok', 'delivery#2/build#1', 'delivery#2/test#1', 'delivery#2/build#2', 'delivery#2/test#2', 'finish#2', 'finish#2/ok'])
    expect(sentBack[1]).toEqual(['delivery#2/build#1', 'finish#1', 'Do it better.'])
    expect(last).toEqual({ type: 'done' })
    expect(play(flow, outputs(), ['revise', 'revise']).last).toMatchObject({ type: 'stuck', reason: expect.stringContaining('"delivery" once') })
  })

  it('start where their rule says when the task comes back', () => {
    const inner = group('delivery', 'build', [build, work('test', to('end'))], to('end'), [gate('ok')])
    inner.group.start = [when('test', "entry.reason == 'changes_requested'"), otherwise('build')]
    expect(play(workflow('delivery', inner), {}, ['revise', 'approve']).visits).toEqual([
      'delivery#1/build#1', 'delivery#1/test#1', 'delivery#1/ok', 'delivery#2/test#1', 'delivery#2/ok',
    ])
  })
})

describe('sending back', () => {
  it('repeats the stage when no route says where to go, and skips its other approvals', () => {
    const flow = workflow('plan', work('plan', to('end'), [gate('one'), gate('two')]))
    const { visits, sentBack } = play(flow, {}, ['revise', 'approve', 'approve'])
    expect(visits).toEqual(['plan#1', 'plan#1/one', 'plan#2', 'plan#2/one', 'plan#2/two'])
    expect(sentBack).toEqual([['plan#2', 'plan#1', 'Do it better.']])
  })
})

describe('help from you', () => {
  const log = (...events: object[]) => events.map((event, index) => ({ position: index + 1, taskId: 1, at: '', ...event }) as HistoryEntry)
  const started = (visit: string) => ({ type: 'visit.started', visit, runId: `run-${visit}` })
  const finished = (visit: string, output: object = {}) => ({ type: 'visit.finished', visit, output })
  const broke = (visit: string) => ({ type: 'visit.failed', visit, reason: 'It broke.' })
  const flow = workflow('work', group('work', 'build', [
    work('build', to('test'), [gate('ok')]),
    work('test', [when('build', 'tests.failed > 0', 1), otherwise('end')]),
  ], to('end')))
  const approved = (visit: string) => ({ type: 'approval.answered', visit: `${visit}/ok`, answer: 'approve', by: 'me' })

  it('repeats only the stage that failed, with your note and what it was sent back for', () => {
    const until = [
      started('work#1/build#1'), finished('work#1/build#1'), approved('work#1/build#1'),
      started('work#1/test#1'), finished('work#1/test#1', failed(1)),
      started('work#1/build#2'), broke('work#1/build#2'),
    ]
    expect(nextStep(flow, log(...until))).toEqual({ type: 'failed', visit: 'work#1/build#2', reason: 'It broke.' })
    const next = nextStep(flow, log(...until, { type: 'retried', visit: 'work#1/build#2', by: 'me', note: 'Look at main.ts.' }))
    expect(next).toMatchObject({
      type: 'start',
      visit: 'work#1/build#3',
      sentBack: { from: 'work#1/test#1', reason: 'When tests.failed > 0.' },
      retryOf: { visit: 'work#1/build#2', reason: 'It broke.' },
      note: 'Look at main.ts.',
    })
  })

  it('goes on in the stage that asked, still knows why it was sent back, and uses up no round', () => {
    const asked = (visit: string) => ({ type: 'question.asked', visit, question: 'Which one?', options: ['A', 'B'] })
    const until = [
      started('work#1/build#1'), finished('work#1/build#1'), approved('work#1/build#1'),
      started('work#1/test#1'), finished('work#1/test#1', failed(1)),
      started('work#1/build#2'), asked('work#1/build#2'),
    ]
    expect(nextStep(flow, log(...until))).toEqual({ type: 'asking', visit: 'work#1/build#2', question: 'Which one?' })
    const reply = { type: 'question.answered', visit: 'work#1/build#2', answer: 'A', by: 'me' }
    expect(nextStep(flow, log(...until, reply))).toMatchObject({
      type: 'start', visit: 'work#1/build#3', answered: true, sentBack: { from: 'work#1/test#1', reason: 'When tests.failed > 0.' },
    })
    const passed = [started('work#1/build#3'), finished('work#1/build#3'), approved('work#1/build#3'), started('work#1/test#2'), finished('work#1/test#2', failed(0))]
    expect(nextStep(flow, log(...until, reply, ...passed))).toEqual({ type: 'done' })
  })

  it('goes on in the stage whose answer was not true, and counts how often', () => {
    const refused = (visit: string) => ({ type: 'visit.refused', visit, reason: 'No such file.', output: {} })
    const until = [started('work#1/build#1'), refused('work#1/build#1'), started('work#1/build#2'), refused('work#1/build#2')]
    expect(nextStep(flow, log(...until))).toMatchObject({
      type: 'start', visit: 'work#1/build#3', corrects: { visit: 'work#1/build#2', reason: 'No such file.', tries: 2 },
    })
    const retried = [started('work#1/build#3'), broke('work#1/build#3'), { type: 'retried', visit: 'work#1/build#3', by: 'me' }]
    const next = nextStep(flow, log(...until, ...retried))
    expect(next).toMatchObject({ visit: 'work#1/build#4' })
    expect(next).not.toHaveProperty('corrects')
  })

  it('passes on a note from when the task failed between visits, once', () => {
    const until = [{ type: 'retried', by: 'me', note: 'The repo is back.' }]
    expect(nextStep(flow, log(...until))).toMatchObject({ type: 'start', visit: 'work#1/build#1', note: 'The repo is back.' })
    const later = [...until, started('work#1/build#1'), finished('work#1/build#1'), approved('work#1/build#1'), { type: 'main.unchanged', visit: 'work#1/build#1/ok' }]
    expect(nextStep(flow, log(...later))).toMatchObject({ type: 'start', visit: 'work#1/test#1', note: undefined })
  })

  const round = (count: number) => [
    started(`work#1/build#${count}`), finished(`work#1/build#${count}`), approved(`work#1/build#${count}`),
    started(`work#1/test#${count}`), finished(`work#1/test#${count}`, failed(1)),
  ]

  it('raises a limit by the rounds you add, and stops there again', () => {
    const added = { type: 'rounds.added', visit: 'work#1/test#2', rounds: 2, by: 'me', note: 'Nearly there.' }
    const until = [...round(1), ...round(2)]
    expect(nextStep(flow, log(...until))).toMatchObject({ type: 'stuck', visit: 'work#1/test#2', atLimit: true })
    expect(nextStep(flow, log(...until, added))).toMatchObject({ type: 'start', visit: 'work#1/build#3', note: 'Nearly there.', sentBack: { from: 'work#1/test#2' } })
    expect(nextStep(flow, log(...until, added, ...round(3)))).toMatchObject({ type: 'start', visit: 'work#1/build#4', note: undefined })
    expect(nextStep(flow, log(...until, added, ...round(3), ...round(4)))).toMatchObject({ type: 'stuck', visit: 'work#1/test#4', reason: expect.stringContaining('3 times') })
  })

  it('can repeat the stage it is stuck after, instead of going back', () => {
    const until = [...round(1), ...round(2), { type: 'retried', visit: 'work#1/test#2', by: 'me' }]
    expect(nextStep(flow, log(...until))).toMatchObject({ type: 'start', visit: 'work#1/test#3', retryOf: { visit: 'work#1/test#2', reason: undefined } })
    expect(nextStep(flow, log(...until, started('work#1/test#3'), finished('work#1/test#3', failed(0))))).toEqual({ type: 'done' })
  })
})

it('lists stages as work moves through them, without going back', () => {
  const flow = workflow('b', work('d', to('end')), work('c', [when('b', 'x.y == 1', 1), when('end', 'x.y == 2'), otherwise('d')]), work('b', to('c')))
  expect(stagesInOrder(flow).map(({ name }) => name)).toEqual(['b', 'c', 'd'])
})

it('lists a stage before the ones that send work back to it, whichever route comes first', () => {
  const flow = workflow('back', work('back', [when('front', 'x.y == 1'), otherwise('review')]), work('front', to('review')), work('review', [when('back', 'x.y == 1', 3), when('front', 'x.y == 2', 3), when('extra', 'x.y == 3', 1), otherwise('end')]), work('extra', to('end')))
  expect(stagesInOrder(flow).map(({ name }) => name)).toEqual(['back', 'front', 'review', 'extra'])
})

describe("the repository's own checks", () => {
  const flow = workflow('build', work('build', to('end'), [gate('ok')]))
  const log = (...events: object[]) => events.map((event, index) => ({ position: index + 1, taskId: 1, at: '', ...event }) as HistoryEntry)
  const built = [{ type: 'visit.started', visit: 'build#1', runId: 'a' }, { type: 'visit.finished', visit: 'build#1', output: {}, commit: 'c1' }]
  const next = (...events: object[]) => nextStep(flow, log(...built, ...events), true)
  const failed = { type: 'checks.failed', visit: 'build#1', reason: 'No sandbox.' }

  it('come before the approval, and only for a repository that has some', () => {
    expect(next()).toEqual({ type: 'check', visit: 'build#1' })
    expect(next({ type: 'checks.started', visit: 'build#1', runId: 'x' })).toEqual({ type: 'check', visit: 'build#1', runId: 'x' })
    expect(nextStep(flow, log(...built))).toMatchObject({ type: 'waiting' })
  })

  it('are done again alone when they could not be run', () => {
    expect(next(failed)).toEqual({ type: 'failed', visit: 'build#1', reason: 'No sandbox.', ofChecks: true })
    expect(next(failed, { type: 'retried', by: 'me' })).toEqual({ type: 'check', visit: 'build#1' })
  })

  it('look again after a fix that changed nothing', () => {
    const results = [{ command: 'npm test', exitCode: 1, output: 'no' }]
    const again = [{ type: 'checks.finished', visit: 'build#1', results }, { type: 'visit.started', visit: 'build#2', runId: 'b' }, { type: 'visit.finished', visit: 'build#2', output: {} }]
    expect(next(...again)).toEqual({ type: 'check', visit: 'build#2' })
    expect(next(...again, { type: 'checks.finished', visit: 'build#2', results })).toMatchObject({ type: 'stuck', visit: 'build#2', atLimit: true })
  })
})
