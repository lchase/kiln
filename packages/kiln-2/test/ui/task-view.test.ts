import { describe, expect, it } from 'vitest'
import type { SourceStatus, HistoryEntry, StageSummary, Task, TaskDetails, TaskSummary } from '../../src/task.js'
import { limitLabel, costLabel, describeEntry, durationLabel, filesOf, isPicture, eventsOf, listLabel, mainLabel, openApproval, openQuestion, outputsOf, pathOf, roundsOf, pullRequestLabel, sizeLabel, sourceLabel, stepToShow, tabIn, TABS, firstTab, totals, triesOf, visitLabel, waitLabel, whenLabel, whyClosed, openTicket, ranWith, historyLines, phaseLabel, reasonParts, groupTasks, workerOf, issueLabel, pauseLabel, taskLabel, windowLabel } from '../../ui/lib/task-view.js'

const NOW = new Date(2026, 11, 23, 14, 30)
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString()
const entry = (event: object, minutes = 0) => ({ position: 1, taskId: 1, at: at(minutes), ...event }) as HistoryEntry

describe('labels', () => {
  it('names a visit, and counts tries from the second', () => {
    expect(visitLabel('plan#1')).toBe('plan')
    expect(visitLabel('delivery#1/build#2')).toBe('delivery / build, try 2')
    expect(visitLabel('delivery#2/build#1')).toBe('delivery, try 2 / build')
    expect(visitLabel('plan#1/plan_ok')).toBe('plan / plan ok')
    expect(visitLabel('round#2/fix#1')).toBe('round 2 / fix')
  })

  it('names the source with its key', () => {
    expect(sourceLabel({ source: 'manual', dedupeKey: 'manual:abc' })).toBe('Added here')
    expect(sourceLabel({ source: 'markdown', dedupeKey: 'markdown:01-fix #2.md#0a1b2c3d4e5f' })).toBe('01-fix #2.md')
    expect(sourceLabel({ source: 'jira', dedupeKey: 'jira:KILN-12' })).toBe('Jira KILN-12')
    expect(sourceLabel({ source: 'github', dedupeKey: 'github:me/app#12' })).toBe('GitHub me/app#12')
  })

  it('names a pull request by its number', () => {
    const url = 'https://github.com/me/app/pull/12'
    expect(pullRequestLabel(url)).toBe('Pull request #12')
    expect(describeEntry(entry({ type: 'pull_request.opened', url, draft: true }))?.text).toBe(`Opened a draft pull request: ${url}`)
    expect(describeEntry(entry({ type: 'pull_request.opened', url, draft: false }))?.text).toBe(`Opened a pull request: ${url}`)
  })

  it('lists words as a sentence does', () => {
    expect(listLabel(['started'])).toBe('started')
    expect(listLabel(['started', 'needs you', 'done'])).toBe('started, needs you and done')
  })

  it('shows the price, or the tokens when the agent gave none', () => {
    expect(costLabel({ tokens: 5000, usd: 1.239 })).toBe('$1.24')
    expect(costLabel({ tokens: 5, usd: 0.001 })).toBe('< $0.01')
    expect(costLabel({ tokens: 5200 })).toBe('5k tokens')
    expect(costLabel({ tokens: 0 })).toBe('–')
  })

  it('shows a time for today and a day for before', () => {
    expect(whenLabel(at(-60), NOW)).toMatch(/30/)
    expect(whenLabel(at(-15 * 60), NOW)).toBe('Yesterday')
    expect(whenLabel(at(-48 * 60), NOW)).toMatch(/21/)
    expect(whenLabel(new Date(2025, 0, 2).toISOString(), NOW)).toMatch(/2025/)
  })

  it('keeps durations short', () => {
    expect([4_400, 65_000, 3_660_000, 90_000_000, -5].map(durationLabel)).toEqual(['4s', '1m 5s', '1h 1m', '1d 1h', '0s'])
  })

  it('says how long something waited, without seconds', () => {
    expect([4_400, 65_000, 3_660_000, 90_000_000].map(waitLabel)).toEqual(['under a minute', '1m', '1h 1m', '1d 1h'])
  })
})

it('counts tasks by state and adds up what they cost', () => {
  const task = (state: string, usage: object) => ({ state, usage }) as TaskSummary
  expect(totals([task('running', { tokens: 1, usd: 0.5 }), task('waiting', { tokens: 2, usd: 0.25 }), task('queued', { tokens: 0 }), task('blocked', { tokens: 0 })])).toEqual({
    running: 1, queued: 1, blocked: 1, waiting: 1, usage: { tokens: 3, usd: 0.75 },
  })
})

describe('pathOf', () => {
  const stages: StageSummary[] = [
    { name: 'plan', worker: 'planner', approvals: [{ name: 'plan_ok', question: 'Right?' }] },
    { name: 'build', displayName: 'Build it', worker: 'builder', approvals: [] },
  ]
  const path = (state: Task['state'], ...history: HistoryEntry[]) =>
    pathOf({ stages, history, task: { state } as Task }, NOW).map((step) => `${step.name}: ${step.state}, ${step.detail}`)

  const started = entry({ type: 'visit.started', visit: 'plan#1' }, -10)
  const finished = entry({ type: 'visit.finished', visit: 'plan#1', output: {} }, -8)
  const opened = entry({ type: 'approval.opened', visit: 'plan#1/plan_ok' }, -8)
  const answered = (answer: string) => entry({ type: 'approval.answered', visit: 'plan#1/plan_ok', answer, by: 'lawrence' })
  const LATER = ['Plan ok: later, waits for you', 'Build it: later, builder']

  it('follows a task to its end', () => {
    expect(path('running')).toEqual(['Plan: later, planner', ...LATER])
    expect(path('running', started)).toEqual(['Plan: now, planner · 10m 0s, running', ...LATER])
    expect(path('waiting', started, finished, opened)).toEqual(['Plan: done, planner · 2m 0s', 'Plan ok: now, waits for you', LATER[1]])
    expect(path('running', started, finished, opened, answered('approve'), entry({ type: 'visit.started', visit: 'build#1' }, -1))).toEqual([
      'Plan: done, planner · 2m 0s', 'Plan ok: done, approved by lawrence', 'Build it: now, builder · 1m 0s, running',
    ])
  })

  it('shows the rounds on the pull request, each under its number', () => {
    const work = (name: string): StageSummary => ({ name, worker: 'w', approvals: [] })
    const round: StageSummary = { name: 'round', worker: 'w', approvals: [], stages: [work('fix'), work('look')] }
    const at = (visit: string) => entry({ type: 'visit.started', visit })
    const starts = (number: number) => entry({ type: 'round.started', round: number, commit: 'a' })
    const ends = (number: number) => entry({ type: 'round.finished', round: number, commit: 'b', result: 'pushed' })
    const names = (state: Task['state'], ...history: HistoryEntry[]) =>
      pathOf({ stages: [work('build')], round, history, task: { state, pullRequest: 'https://github.com/a/b/pull/1' } as Task }, NOW).map(({ name }) => name)

    expect(names('in_review', at('build#1'))).toEqual(['Build'])
    expect(names('queued', at('build#1'), starts(1))).toEqual(['Build', 'Round 1: Fix', 'Round 1: Look'])
    const first = [at('build#1'), starts(1), at('round#1/fix#1'), at('round#1/look#1'), at('round#1/fix#2')]
    expect(names('running', ...first)).toEqual(['Build', 'Round 1: Fix', 'Round 1: Look', 'Round 1: Fix, try 2', 'Round 1: Look'])
    expect(names('running', ...first, ends(1), starts(2), at('round#2/fix#1')).slice(3)).toEqual(['Round 1: Fix, try 2', 'Round 2: Fix', 'Round 2: Look'])
    expect(pathOf({ stages: [work('build')], round, history: [], task: { state: 'running' } as Task }, NOW)).toHaveLength(1)
  })

  it('leaves out what lies on another path, and says what may be skipped', () => {
    const stage = (name: string, next: string[], more: Partial<StageSummary> = {}): StageSummary => ({ name, worker: 'w', approvals: [], next, ...more })
    const inside = [stage('build', ['review']), stage('review', ['end', 'proof']), stage('proof', ['end'])]
    const kinds = [
      stage('check', ['investigate', 'reproduce', 'delivery']), stage('reproduce', ['investigate', 'delivery']),
      stage('investigate', ['end'], { approvals: [{ name: 'answered', question: 'Right?' }] }),
      stage('delivery', ['finish'], { stages: inside }), stage('finish', ['end']),
    ]
    const ahead = (...visits: string[]) =>
      pathOf({ stages: kinds, history: visits.map((visit) => entry({ type: 'visit.started', visit })), task: { state: 'running' } as Task }, NOW)
        .filter(({ state }) => state === 'later').map(({ name, detail }) => `${name}${detail.endsWith('if needed') ? '?' : ''}`)

    expect(ahead()).toEqual(['Check', 'Reproduce?', 'Investigate?', 'Answered?', 'Build?', 'Review?', 'Proof?', 'Finish?'])
    expect(ahead('check#1', 'reproduce#1')).toEqual(['Investigate?', 'Answered?', 'Build?', 'Review?', 'Proof?', 'Finish?'])
    expect(ahead('check#1', 'investigate#1')).toEqual(['Answered'])
    expect(ahead('check#1', 'delivery#1/build#1')).toEqual(['Review', 'Proof?', 'Finish'])
  })

  it('has a step for each choice of the foreman, and says what it chose', () => {
    const stages: StageSummary[] = [{ name: 'delivery', worker: 'lead', approvals: [], next: ['end'], stages: [
      { name: 'build', worker: 'builder', approvals: [], next: ['proof', 'end'] }, { name: 'proof', worker: 'builder', approvals: [], next: ['end'] },
    ] }]
    const chose = (to: string) => entry({ type: 'visit.finished', visit: 'delivery#1/foreman#2', output: { next_stage: { to, reason: 'It fits.' } } })
    const history = [entry({ type: 'visit.started', visit: 'delivery#1/build#1' }), entry({ type: 'visit.finished', visit: 'delivery#1/build#1', output: {} }), entry({ type: 'visit.started', visit: 'delivery#1/foreman#2' })]
    const steps = pathOf({ stages, history, task: { state: 'running' } as Task }, NOW)
    expect(steps.map(({ name, state }) => `${name}: ${state}`)).toEqual(['Build: done', 'Choose what comes next: now', 'Proof: later'])
    expect(steps[1]?.detail).toContain('lead')
    expect(visitLabel('delivery#1/foreman#2')).toBe('delivery / foreman')
    expect(workerOf(stages, 'delivery#1/foreman#2')).toBe('lead')
    expect(workerOf(stages, 'foreman#1')).toBe('foreman')
    expect(describeEntry(chose('proof'))).toEqual({ who: 'delivery / foreman', text: 'Chose Proof as the next stage. It fits.' })
    expect(describeEntry(chose('end'))?.text).toBe('Chose to end this part of the work. It fits.')
    expect(describeEntry(chose('none'))?.text).toBe('Chose none of the ways on. It fits.')
  })

  it('says what each round was for, what it changed and what came of it', () => {
    const checked = (commit: string, ...failed: string[]) =>
      entry({ type: 'pull_request.checked', commit, checks: [{ name: 'build', result: 'passed' }, ...failed.map((name) => ({ name, result: 'failed' as const }))] })
    const history = [
      checked('a', 'test'), entry({ type: 'round.started', round: 1, commit: 'a' }),
      entry({ type: 'visit.finished', visit: 'round#1/fix#1', output: {}, commit: 'b' }), entry({ type: 'visit.finished', visit: 'round#1/look#1', output: {} }),
      entry({ type: 'round.finished', round: 1, commit: 'b', result: 'pushed', size: { files: 2, added: 5, removed: 1 } }),
      checked('b', 'lint'), entry({ type: 'rounds.added', rounds: 1, by: 'lawrence', note: 'Try harder.' }), entry({ type: 'round.started', round: 2, commit: 'b' }),
    ].map((each, position) => ({ ...each, position }))
    const rounds = (state: Task['state'], ...more: HistoryEntry[]) =>
      roundsOf({ task: { state, pullRequest: 'https://github.com/a/b/pull/1' } as Task, history: [...history, ...more.map((each, index) => ({ ...each, position: 100 + index }))] })

    expect(rounds('running')).toMatchObject([
      { round: 1, reason: 'test failed', change: 'Commit b: 2 files, +5 −1.', link: 'https://github.com/a/b/compare/a...b', result: '1 check failed: lint. 1 passed.', visit: 'round#1/fix#1' },
      { round: 2, reason: 'lint failed', note: 'Try harder.', change: 'Nothing was pushed.', result: "It isn't done yet." },
    ])
    expect(rounds('stuck')[1]).toMatchObject({ result: 'It stopped before it was done.' })
    expect(rounds('stuck', entry({ type: 'round.finished', round: 2, commit: 'b', result: 'unchanged' }))[1]).toMatchObject({ result: 'It changed nothing.' })
    expect(rounds('in_review', entry({ type: 'round.finished', round: 2, commit: 'c', result: 'pushed' }))[1]).toMatchObject({ change: 'Commit c.', result: "GitHub's checks haven't ended yet." })
  })

  it('says what a round answered to each comment', () => {
    const history = [
      entry({ type: 'pull_request.commented', id: 7, by: 'Copilot', text: 'Bad name.', url: 'u', file: 'a.ts', line: 3 }),
      entry({ type: 'round.started', round: 1, commit: 'a', comments: [7] }),
      entry({ type: 'round.finished', round: 1, commit: 'a', result: 'unchanged', answers: [{ comment: 7, fixed: false, reply: 'It is right.' }] }),
    ].map((each, position) => ({ ...each, position }))
    expect(roundsOf({ task: { state: 'in_review' } as Task, history })).toMatchObject([
      { reason: '1 comment to answer', result: 'It changed nothing, and answered the comments.', answers: [{ file: 'a.ts', line: 3, by: 'Copilot', said: 'Bad name.', fixed: false, reply: 'It is right.' }] },
    ])
  })

  it('shows every round, and what still lies ahead', () => {
    const inside: StageSummary[] = [
      { name: 'build', worker: 'builder', approvals: [] },
      { name: 'test', worker: 'tester', approvals: [] },
    ]
    const nested: StageSummary[] = [{ name: 'delivery', worker: 'lead', stages: inside, approvals: [{ name: 'ok', question: 'Right?' }] }]
    const been = (...visits: string[]) => visits.map((visit) => entry({ type: visit.endsWith('ok') ? 'approval.opened' : 'visit.started', visit }))
    const names = (state: Task['state'], ...visits: string[]) => pathOf({ stages: nested, history: been(...visits), task: { state } as Task }, NOW).map(({ name }) => name)

    expect(names('queued')).toEqual(['Build', 'Test', 'Ok'])
    expect(names('running', 'delivery#1/build#1', 'delivery#1/test#1', 'delivery#1/build#2')).toEqual(['Build', 'Test', 'Build, try 2', 'Test', 'Ok'])
    expect(names('running', 'delivery#1/build#1', 'delivery#1/test#1', 'delivery#1/ok', 'delivery#2/build#1')).toEqual(['Build', 'Test', 'Ok', 'Build, try 2', 'Test', 'Ok'])
    expect(names('done', 'delivery#1/build#1')).toEqual(['Build'])
  })

  it('shows where a task stopped', () => {
    expect(path('rejected', started, finished, opened, answered('reject'))[1]).toBe('Plan ok: failed, rejected by lawrence')
    expect(path('cancelled', started)[0]).toBe('Plan: failed, planner · stopped')
    expect(path('cancelled', started, finished, opened)[1]).toBe(LATER[0])
    expect(path('running', started, entry({ type: 'visit.refused', visit: 'plan#1', reason: 'x', output: {} }, -9))[0]).toBe("Plan: failed, planner · its answer wasn't true")
    expect(path('failed', started, entry({ type: 'visit.failed', visit: 'plan#1', reason: 'x' }, -9))[0]).toBe('Plan: failed, planner · 1m 0s')
  })
})

describe('an approval', () => {
  const history = [
    entry({ type: 'visit.finished', visit: 'plan#1', output: { plan: 1, notes: 'x' } }),
    entry({ type: 'visit.finished', visit: 'build#1', output: { text: 'y' } }),
    entry({ type: 'approval.opened', visit: 'build#1/ok', about: 'build#1', question: 'Right?' }),
  ]
  const details = (state: Task['state'], ...more: HistoryEntry[]) => ({ task: { state } as Task, history: [...history, ...more] })
  const answered = (answer: string, note?: string) => entry({ type: 'approval.answered', visit: 'build#1/ok', answer, by: 'lawrence', note })

  it('is open only while the task waits, and shows what it is about', () => {
    expect(openApproval(details('waiting'))).toMatchObject({ visit: 'build#1/ok', question: 'Right?' })
    expect(openApproval(details('running', answered('approve')))).toBeUndefined()
    expect(outputsOf(history, 'build#1')).toEqual([{ visit: 'build#1', name: 'text', value: 'y' }])
    expect(outputsOf(history)).toHaveLength(3)
  })

  it('says why it closed', () => {
    expect(whyClosed(details('running', answered('approve')))).toBe('lawrence already approved this.')
    expect(whyClosed(details('rejected', answered('reject', 'No.')))).toBe('lawrence already rejected this. Their note: No.')
    expect(whyClosed(details('running', answered('revise', 'Shorter.')))).toBe('lawrence already sent back this. Their note: Shorter.')
    expect(whyClosed(details('running', entry({ type: 'retried', visit: 'build#1', by: 'lawrence' })))).toBe('lawrence already retried this.')
    expect(whyClosed(details('cancelled'))).toBe('This task is cancelled.')
  })
})

it('gathers what was tried at a stage, also inside groups', () => {
  const history = [
    entry({ type: 'visit.started', visit: 'work#1/test#1' }), entry({ type: 'visit.finished', visit: 'work#1/test#1', output: { tests: 3 } }),
    entry({ type: 'visit.started', visit: 'work#1/build#2' }), entry({ type: 'visit.finished', visit: 'work#1/build#2', output: { text: 'y' } }),
    entry({ type: 'visit.started', visit: 'work#1/test#2' }), entry({ type: 'visit.failed', visit: 'work#1/test#2', reason: 'It broke.' }),
  ]
  expect(triesOf(history, 'work#1/test#2')).toEqual([
    { visit: 'work#1/test#1', outputs: [{ visit: 'work#1/test#1', name: 'tests', value: 3 }] },
    { visit: 'work#1/test#2', failure: 'It broke.' },
  ])
  expect(triesOf(history, 'work#1')).toEqual([{ visit: 'work#1', failure: 'It broke.' }])
})

it('describes the history without saying anything twice', () => {
  const lines = [
    entry({ type: 'visit.finished', visit: 'plan#1', output: { plan: {} } }),
    entry({ type: 'approval.opened', visit: 'plan#1/plan_ok', question: 'Right?' }),
    entry({ type: 'state', from: 'running', to: 'waiting', reason: 'Right?' }),
    entry({ type: 'approval.answered', visit: 'plan#1/plan_ok', answer: 'approve', by: 'lawrence', note: 'Go.' }),
    entry({ type: 'state', from: 'waiting', to: 'queued' }),
    entry({ type: 'state', from: 'running', to: 'failed', reason: 'git fetch failed' }),
    entry({ type: 'visit.started', visit: 'build#2', because: 'Any test fails.' }),
    entry({ type: 'retried', visit: 'build#2', by: 'lawrence', note: 'Look again.' }),
    entry({ type: 'state', from: 'failed', to: 'queued' }),
    entry({ type: 'retried', by: 'lawrence' }),
    entry({ type: 'rounds.added', visit: 'test#3', rounds: 2, by: 'lawrence' }),
  ].map(describeEntry)
  expect(lines).toEqual([
    { who: 'plan', text: 'Finished. Produced plan.' },
    { who: 'plan / plan ok', text: 'Asked: Right?' },
    undefined,
    { who: 'lawrence', text: 'Approved. Go.' },
    undefined,
    { who: 'Kiln', text: 'Failed. git fetch failed' },
    { who: 'build, try 2', text: 'Started again. Any test fails.' },
    { who: 'lawrence', text: 'Had build, try 2 done again. Look again.' },
    undefined,
    { who: 'lawrence', text: 'Tried again.' },
    { who: 'lawrence', text: 'Allowed 2 more rounds.' },
  ])
})

it('tells an open question from an open approval, and shows where it was asked', () => {
  const stages: StageSummary[] = [{ name: 'plan', worker: 'planner', approvals: [] }]
  const started = entry({ type: 'visit.started', visit: 'plan#1' }, -2)
  const asked = entry({ type: 'question.asked', visit: 'plan#1', question: 'CSV or JSON?', options: ['CSV', 'JSON'] }, -1)
  const answered = entry({ type: 'question.answered', visit: 'plan#1', answer: 'CSV', by: 'ann' })
  const waiting = { stages, history: [started, asked], task: { state: 'waiting' } as Task }
  expect(openQuestion(waiting)).toBe(asked)
  expect(openApproval(waiting)).toBeUndefined()
  expect(pathOf(waiting, NOW)).toMatchObject([{ state: 'now', detail: 'waits for your answer' }])

  const running = { stages, history: [started, asked, answered], task: { state: 'running' } as Task }
  expect(openQuestion(running)).toBeUndefined()
  expect(pathOf(running, NOW)[0]).toMatchObject({ state: 'done', detail: 'planner · asked you' })
  expect(whyClosed(running)).toBe('ann already answered this: CSV')
})

it('lists the files of each visit, and tells pictures from the rest', () => {
  const files = [{ name: 'after.PNG', size: 1200 }]
  const history = [entry({ type: 'visit.finished', visit: 'a#1', output: {}, files }), entry({ type: 'visit.finished', visit: 'b#1', output: {} })]
  expect(filesOf(history)).toEqual([{ visit: 'a#1', files }])
  expect(filesOf(history, 'b#1')).toEqual([])
  expect(['after.PNG', 'page.svg', 'log.txt'].map(isPicture)).toEqual([true, false, false])
  expect([12, 1200, 2_500_000].map(sizeLabel)).toEqual(['12 B', '1 kB', '2.5 MB'])
})

describe('a ticket that is not ready', () => {
  const unready = entry({ type: 'ticket.unready', visit: 'plan#1', missing: ['Say where.'] })
  it('is open until the ticket moves on', () => {
    expect(openTicket({ task: { state: 'waiting' } as Task, history: [unready] })).toBe(unready)
    expect(openTicket({ task: { state: 'queued' } as Task, history: [unready] })).toBeUndefined()
    const changed = entry({ type: 'ticket.changed', visit: 'plan#1' })
    expect(whyClosed({ task: { state: 'running' } as Task, history: [unready, changed] })).toContain('checks it again')
    const accepted = entry({ type: 'ticket.accepted', visit: 'plan#1', by: 'ann', note: 'Fine.' })
    expect(whyClosed({ task: { state: 'running' } as Task, history: [unready, accepted] })).toBe('ann already sent on this. Their note: Fine.')
  })
})

describe('stages at the same time', () => {
  const stage = (name: string) => ({ name, worker: 'w', approvals: [] })
  const stages = [{ ...stage('reviews'), parallel: true as const, stages: [stage('a'), stage('b')] }, stage('finish')]
  const started = (visit: string) => entry({ type: 'visit.started', visit, runId: visit })
  const failed = entry({ type: 'visit.failed', visit: 'reviews#1/a#1', reason: 'It broke.' })
  const history = [started('reviews#1/a#1'), started('reviews#1/b#1'), failed, entry({ type: 'visit.finished', visit: 'reviews#1/b#1', output: {} }), started('reviews#1/a#2')]

  it("aren't shown as still to come when one is done again", () => {
    const steps = pathOf({ stages, history, task: { state: 'running' } as Task }, new Date())
    expect(steps.map(({ name, state }) => [name, state])).toEqual([['A', 'failed'], ['B', 'done'], ['A, try 2', 'now'], ['Finish', 'later']])
  })

  it('can each ask something, one after the other', () => {
    const asked = (visit: string, question: string) => entry({ type: 'question.asked', visit, question, options: [] })
    const [a, b] = [asked('reviews#1/a#1', 'A?'), asked('reviews#1/b#1', 'B?')]
    expect(openQuestion({ task: { state: 'waiting', reason: 'A?' } as Task, history: [a, b] })).toBe(a)
    const answered = entry({ type: 'question.answered', visit: 'reviews#1/b#1', answer: 'x', by: 'ann' })
    expect(openQuestion({ task: { state: 'waiting', reason: 'A?' } as Task, history: [a, b, answered] })).toBe(a)
  })
})

describe('ranWith', () => {
  const started = (visit: string, yak?: string) => entry({ type: 'visit.started', visit, runId: visit, ...(yak ? { versions: { kiln: '2.0.0', yak } } : {}) })
  const finished = (visit: string, model: string, claudeCode = '2.1.0') => entry({ type: 'visit.finished', visit, output: {}, agent: { models: [model], claudeCode } })

  it('shows an updated tool on the later stages only', () => {
    const history = [
      started('plan#1', '0.12.0'), finished('plan#1', 'opus'), started('build#1', '0.12.0'), finished('build#1', 'sonnet'),
      started('test#1', '0.13.0'), finished('test#1', 'sonnet'), started('proof#1', '0.13.0'),
    ]
    expect(ranWith(history)).toEqual([
      { tools: 'Kiln 2.0.0, yak 0.12.0, Claude Code 2.1.0', visits: [{ visit: 'plan#1', models: 'opus' }, { visit: 'build#1', models: 'sonnet' }] },
      { tools: 'Kiln 2.0.0, yak 0.13.0, Claude Code 2.1.0', visits: [{ visit: 'test#1', models: 'sonnet' }, { visit: 'proof#1', models: 'model not known' }] },
    ])
  })

  it('says how many agents a visit started itself', () => {
    const agent = { models: ['opus'], claudeCode: '2.1.0', helpers: { count: 6, models: ['sonnet'] } }
    const [group] = ranWith([started('review#1', '0.12.0'), entry({ type: 'visit.finished', visit: 'review#1', output: {}, agent })])
    expect(group?.visits).toEqual([{ visit: 'review#1', models: 'opus, with 6 agents that it started (also used sonnet)' }])
  })

  it('leaves out visits from before this was recorded', () => {
    expect(ranWith([started('plan#1'), entry({ type: 'visit.finished', visit: 'plan#1', output: {} })])).toEqual([])
  })
})

describe('the task page', () => {
  const stages: StageSummary[] = [
    { name: 'plan', worker: 'planner', approvals: [{ name: 'ok' }] },
    { name: 'build', worker: 'builder', approvals: [] },
  ] as unknown as StageSummary[]
  const shown = (state: Task['state'], history: HistoryEntry[], more: object = {}) => {
    const details = { stages, history, task: { state } as Task, ...more } as TaskDetails
    return stepToShow(pathOf(details, NOW), details)?.key
  }
  const started = (visit: string) => entry({ type: 'visit.started', visit, runId: visit })
  const finished = (visit: string) => entry({ type: 'visit.finished', visit, output: { text: 'x' } })
  const planned = [started('plan#1'), finished('plan#1'), entry({ type: 'approval.opened', visit: 'plan#1/ok', about: 'plan#1', question: 'Good?' })]

  it('opens at what you are asked to judge, and not at the question', () => {
    expect(shown('waiting', planned)).toBe('plan#1')
  })

  it('opens at the stage at work, or the last result between two, and at the stage that needs help', () => {
    expect(shown('running', [started('plan#1')])).toBe('plan#1')
    expect(shown('running', [...planned, started('build#1')])).toBe('build#1')
    expect(shown('running', planned)).toBe('plan#1')
    expect(shown('failed', [...planned, started('build#1'), entry({ type: 'visit.failed', visit: 'build#1', reason: 'No.' })], { help: { visit: 'build#1' } })).toBe('build#1')
    expect(shown('queued', [])).toBeUndefined()
  })

  it('keeps with a step only what its state and its results do not say', () => {
    expect(eventsOf([...planned, entry({ type: 'visit.failed', visit: 'plan#1', reason: 'No.' })], 'plan#1').map(({ type }) => type)).toEqual(['visit.failed'])
    expect(eventsOf(planned, 'plan#1/ok').map(({ type }) => type)).toEqual(['approval.opened'])
  })

  it('leaves out of the history what a later line says too', () => {
    const again = entry({ type: 'visit.started', visit: 'build#2', runId: 'b', because: 'Tests fail.' })
    const checking = entry({ type: 'checks.started', visit: 'build#2', runId: 'c' })
    const checked = entry({ type: 'checks.finished', visit: 'build#2', results: [] })
    const lines = historyLines([started('plan#1'), finished('plan#1'), again, finished('build#2'), checking, checked, started('test#1')])
    expect(lines.map((line) => ('visit' in line ? `${line.type} ${line.visit}` : line.type))).toEqual([
      'visit.finished plan#1', 'visit.started build#2', 'visit.finished build#2', 'checks.finished build#2', 'visit.started test#1',
    ])
    expect(historyLines([checking])).toHaveLength(1)
  })

  it('keeps what a command printed apart from the reason', () => {
    expect(reasonParts('It failed.')).toEqual({ words: 'It failed.' })
    expect(reasonParts('Setup failed.\n\n$ npm ci\n\nnpm error')).toEqual({ words: 'Setup failed.', printed: '$ npm ci\n\nnpm error' })
  })

  it('says what happened on GitHub', () => {
    const line = (event: object) => {
      const { who, text } = describeEntry({ position: 1, taskId: 1, at: '', ...event } as HistoryEntry) ?? {}
      return `${who}: ${text}`
    }
    const commit = 'abcdef1234567'
    const checks = (...results: string[]) => line({ type: 'pull_request.checked', commit, checks: results.map((result, index) => ({ name: `check ${index + 1}`, result })) })
    expect(checks('passed', 'passed', 'skipped')).toBe('GitHub: All 2 checks passed. On commit abcdef1.')
    expect(checks('passed', 'failed')).toBe('GitHub: 1 check failed: check 2. 1 passed. On commit abcdef1.')
    expect(checks('skipped')).toBe('GitHub: Every check was skipped. On commit abcdef1.')
    expect(line({ type: 'pull_request.pushed', commit, commits: 1, by: ['Maria'] })).toBe('Maria: Pushed 1 commit. Kiln goes on from commit abcdef1.')
    expect(line({ type: 'pull_request.pushed', commit, by: [] })).toBe('Someone: Rewrote the branch. Kiln goes on from commit abcdef1.')
    expect(line({ type: 'pull_request.commented', by: 'Copilot', text: `This\n\ncan be ${'x'.repeat(300)}`, file: 'a.ts', line: 3 })).toMatch(/^Copilot: Commented on a\.ts, line 3: This can be x{188}…$/)
    expect(line({ type: 'pull_request.reviewed', by: 'maria', verdict: 'approved', text: '' })).toBe('maria: Approved the pull request.')
    expect(line({ type: 'pull_request.merged', by: 'maria', commit })).toBe('maria: Merged the pull request as commit abcdef1.')
    expect(describeEntry({ position: 1, taskId: 1, at: '', type: 'state', from: 'in_review', to: 'done' })).toBeUndefined()
  })

  it('groups tasks by what needs you, what runs and what is finished', () => {
    const tasks = (['done', 'in_review', 'queued', 'running', 'waiting', 'cancelled', 'failed', 'stuck', 'rejected'] as const).map((state, index) => ({ state, updatedAt: at(-index) }) as TaskSummary)
    const states = (list: TaskSummary[]) => list.map(({ state }) => state)
    const { needsYou, running, finished } = groupTasks(tasks)
    expect(states(needsYou)).toEqual(['stuck', 'failed', 'waiting'])
    expect(states(running)).toEqual(['running', 'queued', 'in_review'])
    expect(states(finished)).toEqual(['done', 'cancelled', 'rejected'])
  })

  it("finds the worker of a visit's stage, or of the group around it", () => {
    const stages = [
      { name: 'plan', worker: 'planner', approvals: [] },
      { name: 'delivery', worker: 'lead', approvals: [], stages: [{ name: 'build', worker: 'builder', approvals: [] }] },
    ] as StageSummary[]
    expect(workerOf(stages, 'plan#1')).toBe('planner')
    expect(workerOf(stages, 'delivery#1/build#2')).toBe('builder')
    expect(workerOf(stages, 'delivery#1/shared#1')).toBe('lead')
    expect(workerOf(stages, 'round#2/fix#1')).toBeUndefined()
  })

  it('names the issue without its repository', () => {
    expect(issueLabel({ source: 'github', dedupeKey: 'github:me/app#12', repo: 'me/app' })).toBe('#12')
    expect(issueLabel({ source: 'jira', dedupeKey: 'jira:KILN-12', repo: 'me/app' })).toBe('KILN-12')
    expect(issueLabel({ source: 'markdown', dedupeKey: 'markdown:01-fix.md#0a1b2c3d4e5f', repo: 'me/app' })).toBe('01-fix.md')
    expect(issueLabel({ source: 'manual', dedupeKey: 'manual:abc', repo: 'me/app' })).toBeUndefined()
  })

  it('says what goes on in a running stage, and when it has gone quiet', () => {
    const working = (minutes: number) => phaseLabel({ phase: 'working', lines: [], left: 0, lastAt: at(minutes) }, NOW)
    expect(phaseLabel({ phase: 'setup', lines: [], left: 0 }, NOW)).toContain("repository's own setup")
    expect(phaseLabel({ phase: 'starting', lines: [], left: 0 }, NOW)).toBe('The agent is being started.')
    expect(working(0)).toBe('The agent is at work.')
    expect(working(-5)).toContain('nothing new has come from it for 5m 0s')
  })

  it('says what approving does while the main branch has something new', () => {
    expect(mainLabel({ branch: 'main', commits: 0, conflicts: [] })).toBeUndefined()
    expect(mainLabel({ branch: 'main', commits: 1, conflicts: [] })).toEqual({ title: 'main has 1 new commit since this work was done', text: expect.stringContaining('merges what is new first') })
    expect(mainLabel({ branch: 'main', commits: 2, conflicts: ['a.ts', 'b.ts'] })?.text).toContain('conflicts with it in a.ts and b.ts')
  })

  it('reads the tab from the address', () => {
    expect(['?tab=history', '?tab=nonsense', '?tab=constructor', ''].map(tabIn)).toEqual(['history', undefined, undefined, undefined])
    expect(TABS).toEqual(['result', 'changes', 'stages', 'history'])
  })

  it('opens a link to a tab that is gone on the tab that shows it now', () => {
    expect(['?tab=review', '?tab=review&part=findings', '?tab=review&part=changes', '?tab=pull-request', '?tab=ticket', '?tab=details'].map(tabIn)).toEqual(['result', 'result', 'changes', 'result', 'result', 'history'])
  })

  it('opens a finished task on its result, and a running one on what it does now', () => {
    expect((['done', 'rejected', 'cancelled', 'in_review'] as const).map((state) => firstTab(state, false))).toEqual(['result', 'result', 'result', 'result'])
    expect(firstTab('waiting', true)).toBe('result')
    expect((['running', 'queued', 'blocked', 'waiting', 'failed', 'stuck'] as const).map((state) => firstTab(state, false))).toEqual(['stages', 'stages', 'stages', 'stages', 'stages', 'stages'])
  })
})

it('says how full a limit of the Claude plan is, and when it resets', () => {
  const now = new Date(2026, 11, 21, 10, 0)
  const label = (used: number, resetsAt: Date) => windowLabel({ limit: 'weekly', used, resetsAt: resetsAt.toISOString() }, now)
  expect(label(0.429, new Date(2026, 11, 21, 14, 5))).toMatch(/^Claude's weekly limit: 42% used, resets at .*05/)
  expect(label(1.2, new Date(2026, 11, 22, 9, 0))).toMatch(/: 100% used, resets tomorrow at /)
  expect(label(0, new Date(2026, 11, 24, 9, 0))).toMatch(/resets on Thursday at /)
  // A week from now has the same name as today.
  expect(label(0, new Date(2026, 11, 28, 9, 0))).toMatch(/resets on .*28.* at /)
  expect(pauseLabel({ until: new Date(2026, 11, 21, 14, 5).toISOString() }, now).title).toBe("Claude's usage limit is reached")
})

it('calls a task that waits for a limit paused, and not failed', () => {
  const paused = { state: 'queued', reason: "Claude's weekly limit was reached." } as const
  expect(taskLabel(paused)).toBe('Paused')
  expect(taskLabel({ state: 'queued' })).toBe('Queued')
  const history = [entry({ type: 'visit.started', visit: 'build#1', runId: 'r' }), entry({ type: 'visit.paused', visit: 'build#1', limit: 'weekly', until: at(60) }, 2)]
  expect(historyLines(history).map((line) => describeEntry(line)?.text)).toEqual(["Paused, because Claude's weekly limit was reached."])
  const stages = [{ name: 'build', worker: 'builder', approvals: [], next: ['end'] }] as StageSummary[]
  const step = (state: object) => pathOf({ stages, history, task: { id: 1, blockedBy: [], ...state } } as unknown as TaskDetails, new Date())[0]
  expect(step(paused)).toMatchObject({ detail: 'builder · paused at a limit', state: 'now' })
  expect(step({ state: 'running' })).toMatchObject({ state: 'done' })
})

it('says how much of a daily limit is left, and when the next one can come in', () => {
  const now = new Date(2026, 11, 27, 14, 0)
  const status = (more: object) => limitLabel({ addedToday: 3, newTasksPerDay: 10, held: 0, ...more } as SourceStatus, now)
  expect(status({})).toBe('Kiln can take in 7 more now.')
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).toISOString()
  expect(status({ addedToday: 10, nextAt: at(27, 18) })).toMatch(/^Limit reached\. The next one can come in at \S.*\.$/)
  expect(status({ addedToday: 10, nextAt: at(28, 9), held: 2 })).toMatch(/come in tomorrow at .*\. 2 more are waiting\.$/)
})
