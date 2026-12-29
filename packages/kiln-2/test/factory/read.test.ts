import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeFactory } from '../../src/factory/describe.js'
import type { GroupStage, WorkStage } from '../../src/factory/types.js'
import { exampleWithoutSkills } from '../run/example.js'
import { copyExample } from './helpers.js'

describe('the example factories', () => {
  it('loads a straight workflow that Kiln can run', () => {
    const factory = copyExample('simple').load()

    expect(factory.notYet).toEqual([])
    expect(factory.workers.map(({ name, role, model }) => [name, role, model])).toEqual([
      ['builder', 'implement', 'opus'],
      ['lead', 'foreman', 'sonnet'],
      ['planner', 'spec', 'sonnet'],
    ])
    const [plan, build] = factory.workflow?.stages as [WorkStage, WorkStage]
    expect(plan).toMatchObject({ name: 'plan', worker: 'planner', to: [{ to: 'build' }], gates: [{ name: 'plan_ok' }] })
    expect(plan.prompt).toContain('List the steps to take')
    expect(plan.artifacts[0]).toMatchObject({ name: 'plan', schema: { required: ['steps'] } })
    expect(build.to).toEqual([{ to: 'end', otherwise: false }])
  })

  it('loads groups inside groups, loops and both kinds of route', () => {
    const factory = copyExample('delivery').load()
    const delivery = factory.workflow?.stages.find(({ name }) => name === 'delivery') as GroupStage
    const [, test, reviews] = delivery.group.stages as [WorkStage, WorkStage, GroupStage]

    expect(delivery.group.worker).toBe('delivery-lead')
    expect(test.to).toMatchObject([
      { to: 'build', maxVisits: 3, rule: { output: 'tests', field: ['failed'], operator: '>', value: 0 } },
      { to: 'reviews', otherwise: true },
    ])
    expect(reviews.group).toMatchObject({ parallel: true, stages: [{ name: 'correctness' }, { name: 'security' }] })
    expect(reviews.to[2]).toMatchObject({ to: 'end', rule: undefined, otherwise: false })
    expect(describeFactory(factory)).toContain('-> build (if tests.failed > 0, at most 3 times)')
  })

  it('names what it cannot run yet, with the line', () => {
    const factory = copyExample('delivery')
    expect(factory.load().notYet).toEqual([])
    factory.replace('factory.yaml', '          prompt: Is this ready to become a pull request?\n', '          prompt: Is this ready to become a pull request?\n          when: The change is large.\n')
    expect(factory.load().notYet).toEqual([{ file: 'factory.yaml', line: expect.any(Number), message: expect.stringContaining("can't ask for an approval only sometimes yet") }])
  })
})

describe('mistakes in factory.yaml', () => {
  // Each case changes the straight example in one way.
  it.each([
    ['a misspelled key', 'worker: planner', 'worker: planner\n      promt: x', /^factory\.yaml:15: blueprint\.stages\.plan\.promt: isn't a known key/],
    ['a missing key', '      to: build\n', '', /^factory\.yaml:13: blueprint\.stages\.plan: is missing "to"/],
    ['an unknown next stage', 'to: build', 'to: biuld', /^factory\.yaml:24: .*"biuld" isn't a stage in this group\. It has: plan, build/],
    ['an unknown worker', 'worker: planner', 'worker: planer', /^factory\.yaml:14: .*there is no worker "planer"/],
    ['a prompt file that is missing', 'stages/plan.md', 'stages/plan2.md', /^factory\.yaml:15: .*no file "stages\/plan2\.md"/],
    ['a prompt file outside the factory', 'stages/plan.md', '../plan.md', /^factory\.yaml:15: .*outside the factory folder/],
    ['a key used twice', 'name: Simple', 'name: Simple\nname: Again', /^factory\.yaml:4: this key is already used/],
    ['another spec version', '"0.2.0"', '"0.3.0"', /^factory\.yaml:2: schemaVersion: Kiln reads version "0\.2\.0"/],
    ['a reserved stage name', '    build:\n', '    foreman:\n', /^factory\.yaml:25: .*is a reserved name/],
    ['a start that skips everything', 'start: { to: plan }', 'start: { to: end }', /^factory\.yaml:11: .*can't go straight to "end"/],
    ['a path that never ends', 'to: end', 'to: plan', /^factory\.yaml:11: .*no path from here reaches "end"/],
    ['a root worker that is not the foreman', 'worker: lead', 'worker: builder', /^factory\.yaml:10: .*must be the foreman, "lead"/],
    ['broken YAML', 'name: Simple', 'name: [Simple', /^factory\.yaml:\d+: /],
  ])('reports %s', (_, from, to, expected) => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', from, to)
    const problems = factory.problems()
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(expected)
  })

  it('reports a stage with no work in it once', () => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', '      prompt: { file: stages/build.md }\n', '')
    expect(factory.problems()).toEqual([
      'factory.yaml:25: blueprint.stages.build: needs one of these keys: prompt, start, stages',
    ])
  })

  it('reports every mistake at once', () => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', 'worker: planner', 'worker: planer')
    factory.replace('factory.yaml', 'to: build', 'to: biuld')
    factory.replace('workers/builder/worker.md', 'implement', 'implementer')
    expect(factory.problems()).toHaveLength(3)
  })

  it('reports a missing factory.yaml', () => {
    const factory = copyExample('simple')
    rmSync(factory.file('factory.yaml'))
    expect(factory.problems()[0]).toMatch(/^factory\.yaml: is missing/)
  })

  it('checks repositories on several code forges', () => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', 'repositories:', 'codeForges: [github, gitlab]\nrepositories:')
    expect(factory.problems()).toEqual([expect.stringMatching(/^factory\.yaml:6: .*needs "codeForge"/)])
  })
})

describe('questions', () => {
  it('are limited to 3 for each stage, or to its own number', () => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', '        artifacts:\n', '        maxQuestions: 0\n        artifacts:\n')
    const limits = factory.load().workflow!.stages.map((stage) => stage.kind === 'work' && [stage.name, stage.maxQuestions])
    expect(limits).toEqual([['plan', 0], ['build', 3]])
  })

  it('keep their name to themselves', () => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', 'plan: { schema:', 'question: { schema:')
    expect(factory.problems()).toEqual([expect.stringContaining('needs another name')])
  })
})

describe('checks', () => {
  it('are read with the stage', () => {
    const delivery = copyExample('delivery').load().workflow!.stages[1] as GroupStage
    const proof = delivery.group.stages.at(-1) as WorkStage
    expect(proof.checks).toMatchObject([
      { kind: 'every', source: { output: 'ticket', path: ['criteria', 'id'] }, field: { output: 'proof', path: ['entries', 'criterion'] } },
      { kind: 'handedOver', field: { text: 'proof.entries.files' } },
    ])
  })

  it.each([
    ['of an unknown kind', '{ changed: change.files }', '{ made: change.files }', /checks\[1\].*made/],
    ['that mix two kinds', '{ changed: change.files }', '{ changed: change.files, exists: change.files }', /must be one of: \{ every, in \}/],
    ['with half of a pair', 'every: ticket.criteria.id, in:', 'in:', /must be one of: \{ every, in \}/],
    ['on something that is no field', 'changed: change.files', 'changed: change', /"change" isn't a field/],
    ['on a field that is not defined', 'changed: change.files', 'changed: change.paths', /change doesn't define "paths"/],
    ['on a field that holds no names', 'changed: change.files', 'changed: reading.gaps', /reading\.gaps must be string in its schema/],
    ["on another stage's answer", 'changed: change.files', 'changed: ticket.missing', /this stage never produces "ticket"\. It can use: change, reading/],
    ['against something nobody makes', 'every: ticket.', 'every: tickets.', /no stage produces "tickets"/],
    ['against their own stage', 'every: ticket.criteria.id', 'every: proof.entries.criterion', /"proof" is from this stage itself/],
    ['with a line from elsewhere', 'line: correctness.findings.line', 'line: correctness.line', /must be beside correctness\.findings\.file/],
    ['with a line that is no number', 'line: correctness.findings.line', 'line: correctness.findings.problem', /correctness\.findings\.problem must be integer/],
    ['on files that are never handed over', '            files: A screenshot, or the output of a command, for each criterion.\n', '', /needs "files"/],
  ])('refuse checks %s', (_, from, to, expected) => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', from, to)
    expect(factory.problems()).toEqual([expect.stringMatching(expected)])
  })
})

describe('the ticket check', () => {
  it('quotes from the ticket, and asks nothing unless told to', () => {
    const stage = copyExample('delivery').load().workflow!.stages[0] as WorkStage
    expect(stage).toMatchObject({ ticket: { missing: { text: 'ticket.missing' } }, checks: [{ kind: 'quoted', field: { text: 'ticket.criteria.text' } }], maxQuestions: 0 })
  })

  it.each([
    ['missing: ticket.missing', 'missing: ticket.gaps', /ticket\.missing: ticket doesn't define "gaps"/],
    ['missing: ticket.missing', 'missing: proof.entries', /this stage never produces "proof"/],
    [', missing: ticket.missing', '', /is missing "missing"/],
  ])('refuses %s as %s', (from, to, expected) => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', from, to)
    expect(factory.problems()[0]).toMatch(expected)
  })
})

describe('a stage for a vulnerability', () => {
  it('has Kiln look into the versions and places in its answer', () => {
    const stage = exampleWithoutSkills().load().workflow!.stages.find(({ name }) => name === 'vulnerability')
    expect(stage).toMatchObject({ vulnerability: 'assessment', checks: [{ kind: 'installed', field: { text: 'assessment.packages.name' }, versions: 'installed' }, { kind: 'exists', field: { text: 'assessment.places.file' }, line: 'line' }] })
  })

  it.each([
    ['schemas/assessment.json', '"fixedIn": {', '"fixed_in": {', /x-kiln\.vulnerability: assessment\.packages doesn't define "fixedIn"/],
    ['factory.yaml', 'vulnerability: assessment', 'vulnerability: found', /x-kiln\.vulnerability: this stage never produces "found"/],
    ['schemas/announcement.json', '"text": {', '"body": {', /x-kiln\.publishes: announcement doesn't define "text"/],
    ['factory.yaml', 'versions: repair.updates.installed', 'versions: repair.files', /repair\.files must be beside repair\.updates\.name/],
    ['factory.yaml', 'versions: repair.updates.installed', 'versions: repair.updates.now', /repair\.updates doesn't define "now"/],
  ])('refuses %s with another %s', (file, from, to, expected) => {
    const factory = copyExample('ticket-to-pr')
    factory.replace(file, from, to)
    expect(factory.problems().join('\n')).toMatch(expected)
  })
})

describe('a stage for small fixes', () => {
  it.each([
    ['schemas/decisions.json', '"why": {', '"reason": {', /x-kiln\.perIssue: decisions\.issues doesn't define "why"/],
    ['factory.yaml', 'keepsBehavior: true', 'keepsBehavior: true\n            runChecks: false', /x-kiln\.keepsBehavior: needs the repository's checks after this stage/],
  ])('refuses %s with another %s', (file, from, to, expected) => {
    const factory = copyExample('ticket-to-pr')
    factory.replace(file, from, to)
    expect(factory.problems().join('\n')).toMatch(expected)
  })
})

describe('a stage that makes a list', () => {
  it.each([
    ['schemas/suggestions.json', '"text": {', '"about": {', /x-kiln\.suggests: suggestions\.items doesn't define "text"/],
    ['factory.yaml', 'schemas/flaky-tests.json', 'schemas/suggestions.json', /x-kiln\.suggests: suggestions\.items doesn't define "check"/],
    ['factory.yaml', 'repeatChecks: 5', 'repeatChecks: 1', /repeatChecks/],
    ['factory.yaml', '        suggests: suggestions\n        # Kiln runs', '        # Kiln runs', /x-kiln\.repeatChecks: only works on a stage with "suggests"/],
    ['factory.yaml', "        picked:\n          prompt: Which of this code should go?", "        other: { prompt: Sure?, outputs: Yes. }\n        picked:\n          prompt: Which of this code should go?", /x-kiln\.suggests: needs exactly one approval/],
  ])('refuses %s with %s as %s', (file, from, to, expected) => {
    const factory = copyExample('ticket-to-pr')
    factory.replace(file, from, to)
    expect(factory.problems().join('\n')).toMatch(expected)
  })
})

describe('mistakes in groups and routes', () => {
  it.each([
    ['a misspelled Kiln key', 'maxVisits: 3', 'maxVisit: 3', /^factory\.yaml:46: .*maxVisit: isn't a known key/],
    ['a rule on a field that is not defined', 'tests.failed', 'tests.failures', /^factory\.yaml:46: .*tests doesn't define "failures"/],
    ['a value that the new tests never have', "tests.failed > 0", "newTests.result == 'bad'", /newTests\.result is never "bad"\. It can be "proven", "unproven"/],
    ['a rule on an output that is not defined', 'tests.failed', 'test.failed', /^factory\.yaml:46: .*nothing here produces "test"\. It can use: tests/],
    ['a rule with a value that never happens', "correctness.verdict == 'changes'", "correctness.verdict == 'fail'", /^factory\.yaml:76: .*is never "fail"\. It can be "pass", "changes"/],
    ['a rule that compares different types', 'tests.failed > 0', "tests.failed == 'none'", /^factory\.yaml:46: .*can't be compared with "none"/],
    ['a rule it cannot read', 'tests.failed > 0', 'tests failed', /^factory\.yaml:46: .*isn't a rule/],
    ['an answer an approval never gives', "'revise'", "'maybe'", /^factory\.yaml:114: .*is never "maybe"/],
    ['a stage name used in two groups', '        proof:\n', '        finish:\n', /another group already has a stage with this name/],
    ['the foreman inside a group', 'worker: delivery-lead\n          prompt', 'worker: foreman\n          prompt', /^factory\.yaml:37: .*the foreman can't work inside a group/],
    ['a group led by a worker that already leads it', 'worker: review-lead', 'worker: delivery-lead', /^factory\.yaml:51: .*can't lead a group inside one that it already leads/],
    ['a route out of its group', '          to: end\n      to: finish', '          to: finish\n      to: finish', /^factory\.yaml:96: .*"finish" isn't a stage in this group/],
    ['a parallel group with conditions', '              to: security', '              to:\n                - { stage: security, when: Always. }', /can't have conditions, because the group runs all its stages/],
    ['a parallel stage that says it changes files', '- { exists: correctness.findings.file, line: correctness.findings.line }', '- { changed: correctness.findings.file }', /only read the task's files/],
    ['a review of a field that no stage gives', 'proof: proof.entries\n', 'proof: proof.nothing\n', /x-kiln\.review\.proof/],
    ['a review of findings without a file', 'findings: [correctness.findings, security.findings]', 'findings: [ticket.criteria]', /x-kiln\.review\.findings/],
    ['a review of an output that no stage gives', 'findings: [correctness.findings, security.findings]', 'reading: nothing', /no stage produces "nothing"/],
    ['a Kiln key where it does nothing', 'name: Delivery', 'name: Delivery\nx-kiln: { parallel: true }', /^factory\.yaml:4: x-kiln\.parallel: isn't a known key/],
    ['a fallback that is not last', "x-kiln: { if: security.verdict == 'changes', maxVisits: 3 }", 'x-kiln: { otherwise: true }', /^factory\.yaml:79: .*must be on the last route/],
    ['a loop without a limit', 'if: tests.failed > 0, maxVisits: 3', 'if: tests.failed > 0', /^factory\.yaml:44: .*can go back to "build" forever/],
    ['a loop over plain routes', '          to: end\n      to: finish', '          to: reviews\n      to: finish', /can go back to "reviews" forever/],
  ])('reports %s', (_, from, to, expected) => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', from, to)
    expect(factory.problems()).toContainEqual(expect.stringMatching(expected))
  })

  it('lets a start rule use why the group was entered', () => {
    const start = (reason: string) => `start:
        to:
          - { stage: test, when: Only main moved., x-kiln: { if: entry.reason == '${reason}' } }
          - { stage: build, when: Anything else., x-kiln: { otherwise: true } }`
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', 'start: { to: build }', start('main_moved'))
    expect(factory.problems()).toEqual([])
    factory.replace('factory.yaml', "'main_moved'", "'moved'")
    expect(factory.problems()).toEqual([expect.stringMatching(/entry\.reason is never "moved"/)])
  })

  it('reads what a round on the pull request goes through', () => {
    const factory = copyExample('simple')
    expect(factory.load().round).toBeUndefined()
    factory.replace('factory.yaml', 'blueprint:', "x-kiln: { round: { worker: lead, start: { to: fix }, stages: { fix: { worker: builder, prompt: Fix it., to: end } } } }\n\nblueprint:")
    const { round, notYet } = factory.load()
    expect(notYet).toEqual([])
    expect(factory.load().maxRounds).toBe(4)
    expect(round).toMatchObject({ worker: 'lead', start: [{ to: 'fix' }], stages: [{ name: 'fix', worker: 'builder', prompt: 'Fix it.' }] })
  })

  it.each([
    ['a missing part', '    worker: lead\n    start: { to: fix }\n', '    worker: lead\n', /x-kiln\.round: is missing "start"/],
    ['a shape that the spec does not have', '    worker: lead\n    start: { to: fix }\n', '    worker: lead\n    start: { to: fix }\n    begin: fix\n', /x-kiln\.round\.begin: isn't a known key/],
    ['a stage that is not there', '    worker: lead\n    start: { to: fix }', '    worker: lead\n    start: { to: fixes }', /x-kiln\.round\.start\.to: "fixes" isn't a stage/],
    ['a Kiln key where it does nothing', '    worker: lead\n    start: { to: fix }\n', '    worker: lead\n    start: { to: fix, x-kiln: { if: a } }\n', /x-kiln\.round\.start\.x-kiln/],
    ['a name that rounds need', '    finish:\n      displayName', '    round: { worker: lead, prompt: Hi., to: end }\n    finish:\n      displayName', /blueprint\.stages\.round: needs another name/],
    ['a rule on a reason that rounds never have', '    worker: lead\n    start: { to: fix }', "    worker: lead\n    start: { to: [{ stage: fix, when: New., x-kiln: { if: entry.reason == 'new' } }] }", /entry\.reason is never "new"/],
  ])('finds %s in a round', (_, from, to, expected) => {
    const factory = copyExample('ticket-to-pr')
    factory.replace('factory.yaml', from, to)
    expect(factory.problems()).toContainEqual(expect.stringMatching(expected))
  })

  it('lets only a way out of the blueprint go without a pull request', () => {
    const inExample = (from: string, to: string) => {
      const factory = copyExample('ticket-to-pr')
      factory.replace('factory.yaml', from, to)
      return factory.problems().filter((problem) => problem.includes('pullRequest'))
    }
    const wrong = [expect.stringMatching(/x-kiln\.pullRequest: only works on a route to "end" from a stage at the top of the blueprint/)]
    expect(inExample('name: Ticket to pull request', 'name: The same')).toEqual([])
    expect(inExample("{ if: ticket.kind == 'bug' }", "{ if: ticket.kind == 'bug', pullRequest: false }")).toEqual(wrong)
    expect(inExample('{ if: review.users_notice == false }', '{ if: review.users_notice == false, pullRequest: false }')).toEqual(wrong)
    expect(inExample('{ if: fix.fixed == false }', '{ if: fix.fixed == false, pullRequest: false }')).toEqual(wrong)
    expect(inExample('pullRequest: false, outcome', 'outcome')).toEqual([expect.stringMatching(/x-kiln\.outcome: only works beside "pullRequest: false"/)])
  })

  it('reads how many rounds a pull request gets', () => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', 'blueprint:', "x-kiln: { maxRounds: 2, round: { worker: lead, start: { to: fix }, stages: { fix: { worker: builder, prompt: Fix it., to: end } } } }\n\nblueprint:")
    expect(factory.load().maxRounds).toBe(2)
    factory.replace('factory.yaml', 'maxRounds: 2', 'maxRounds: 0')
    expect(factory.problems()).toEqual([expect.stringMatching(/x-kiln\.maxRounds/)])
    const alone = copyExample('simple')
    alone.replace('factory.yaml', 'blueprint:', 'x-kiln: { maxRounds: 2 }\n\nblueprint:')
    expect(alone.problems()).toEqual([expect.stringMatching(/x-kiln.*round/)])
  })

  it('checks where a round leaves its answers to comments', () => {
    const problems = (from: string, to: string) => {
      const factory = copyExample('ticket-to-pr')
      factory.replace('factory.yaml', from, to)
      return factory.problems().filter((problem) => problem.includes('x-kiln.comments'))
    }
    expect(problems('[Copilot]', '[Copilot, sonar]')).toEqual([])
    expect(problems('answers: fix.comments', 'answers: change.criteria')).toEqual([expect.stringMatching(/no stage of the round produces "change"/)])
    expect(problems('answers: fix.comments', 'answers: fix.files')).not.toEqual([])
    expect(problems('answers: fix.comments', 'answers: fix')).toEqual([expect.stringMatching(/isn't a field/)])
    expect(problems('[Copilot]', '[]')).toHaveLength(1)
  })

  it('lets a round use what the blueprint produced', () => {
    const factory = copyExample('ticket-to-pr')
    const check = '- { exists: review.findings.file, line: review.findings.line }\n        to:\n          - stage: fix'
    factory.replace('factory.yaml', check, check.replace('\n', '\n            - { every: ticket.criteria.id, in: review.findings.lens }\n'))
    // The skills that it takes from elsewhere aren't here.
    const problems = () => factory.problems().filter((problem) => problem.startsWith('factory.yaml'))
    expect(problems()).toEqual([])
    factory.replace('factory.yaml', 'in: review.findings.lens', 'in: ticket.criteria.id')
    expect(problems()).toContainEqual(expect.stringMatching(/this stage never produces "ticket"/))
  })

  it('rejects a rule after a route the foreman decides', () => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', "x-kiln: { if: correctness.verdict == 'changes', maxVisits: 3 }", 'x-kiln: { maxVisits: 3 }')
    expect(factory.problems()).toEqual([expect.stringMatching(/^factory\.yaml:79: .*must come before the routes the foreman decides/)])
  })

  it('rejects a rule that could mean the output of two stages', () => {
    const factory = copyExample('delivery')
    factory.replace('factory.yaml', 'security: { schema', 'correctness: { schema')
    expect(factory.problems()).toContainEqual(expect.stringMatching(/:76: .*2 stages in this group produce "correctness"/))
  })

  it('rejects a rule on a field that may be missing', () => {
    const factory = copyExample('delivery')
    factory.replace('schemas/tests.json', '["failed", "output"]', '["output"]')
    expect(factory.problems()).toEqual([expect.stringMatching(/:46: .*tests\.failed is optional/)])
  })

  it('finds a loop of workers leading each other through separate groups', () => {
    const factory = copyExample('delivery')
    factory.replace(
      'factory.yaml',
      '    finish:\n',
      `    other:
      worker: review-lead
      start: { to: other_inner }
      stages:
        other_inner:
          worker: delivery-lead
          start: { to: other_work }
          stages:
            other_work: { worker: builder, prompt: Work., to: end }
          to: end
      to: end
    finish:
`,
    )
    expect(factory.problems()).toEqual([expect.stringMatching(/other_inner\.worker: "delivery-lead" can't lead a group/)])
  })
})

describe('output schemas', () => {
  it.each([
    ['broken JSON', '{ "type": "object", ', /^schemas\/tests\.json:\d+: /],
    ['a misspelled keyword', '{ "type": "object", "propertys": {} }', /^schemas\/tests\.json: isn't a usable JSON Schema: .*propertys/],
    ['something other than an object', '{ "type": "string" }', /^schemas\/tests\.json:1: must describe an object/],
  ])('reports %s', (_, text, expected) => {
    const factory = copyExample('delivery')
    factory.write('schemas/tests.json', text)
    expect(factory.problems()).toContainEqual(expect.stringMatching(expected))
  })
})

describe('mistakes in workers', () => {
  it.each([
    ['a misspelled setting', 'model: opus', 'modle: opus', /^workers\/builder\/worker\.md:3: modle: isn't a known key/],
    ['an unknown role', 'implement', 'implementer', /^workers\/builder\/worker\.md:2: workerRole: must be one of: foreman, triage/],
    ['a second foreman', 'implement', 'foreman', /^workers\/: only one worker can be the foreman.*builder, lead/],
    ['no settings block', '---\nworkerRole', 'workerRole', /^workers\/builder\/worker\.md:1: must start with a block/],
    ['a model and a harness', 'model: opus', 'model: opus\nharness: { type: claude }', /^workers\/builder\/worker\.md:\d: .*exclude each other/],
    ['spawnableBy beside a blueprint', 'model: opus', 'spawnableBy: [lead]', /:3: spawnableBy: can't be used with a blueprint/],
    ['a runner that is missing', 'model: opus', 'runner: big', /:3: runner: there is no runner "big"/],
    ['a repository the factory lacks', 'model: opus', 'requiredRepos:\n  - { owner: a, name: b }', /:4: requiredRepos\[1\]: a\/b isn't in factory\.yaml/],
    ['a Kiln key', 'model: opus', 'x-kiln: { if: a }', /:3: x-kiln: does nothing here/],
  ])('reports %s', (_, from, to, expected) => {
    const factory = copyExample('simple')
    factory.replace('workers/builder/worker.md', from, to)
    expect(factory.problems()).toEqual([expect.stringMatching(expected)])
  })

  it('needs a foreman and a prompt for each worker', () => {
    const factory = copyExample('simple')
    factory.write('workers/lead/worker.md', '---\n---\n')
    expect(factory.problems()).toEqual([
      'workers/: one worker must have "workerRole: foreman"',
      'workers/lead/worker.md: has no prompt below its settings',
    ])
  })

  it('reads Windows line endings', () => {
    const factory = copyExample('simple')
    const text = readFileSync(factory.file('workers/builder/worker.md'), 'utf8')
    factory.write('workers/builder/worker.md', text.replaceAll('\n', '\r\n'))
    expect(factory.load().workers[0]).toMatchObject({ name: 'builder', model: 'opus' })
  })

  it('does not follow a symbolic link', () => {
    const factory = copyExample('simple')
    rmSync(factory.file('stages/plan.md'))
    symlinkSync(factory.file('stages/build.md'), factory.file('stages/plan.md'))
    expect(factory.problems()).toEqual([expect.stringMatching(/^factory\.yaml:15: .*is a symbolic link/)])
  })
})

describe('parts of the spec Kiln does not have yet', () => {
  it.each([
    ['secrets', 'secrets: [API_KEY]', /^secrets: /],
    ['hooks', 'networkPolicy: {}', /^networkPolicy: /],
    ['shared settings', 'extends: shared/base', /^extends: /],
  ])('names %s in factory.yaml', (_, text, expected) => {
    const factory = copyExample('simple')
    factory.replace('factory.yaml', 'name: Simple', `name: Simple\n${text}`)
    expect(factory.load().notYet).toEqual([{ file: 'factory.yaml', line: 4, message: expect.stringMatching(expected) }])
  })

  it('names folders and worker settings', () => {
    const factory = copyExample('simple')
    factory.write('automations/@me/automation.md', '---\n---\nRun.')
    factory.write('runners/big.yaml', 'platform: {}\n')
    factory.replace('workers/builder/worker.md', 'model: opus', 'runner: big')
    expect(factory.load().notYet.map(({ file }) => file).sort()).toEqual([
      'automations/@me/',
      'runners/',
      'workers/builder/worker.md',
    ])
  })

  it('names a missing blueprint and a shared one', () => {
    const none = copyExample('simple')
    const text = readFileSync(none.file('factory.yaml'), 'utf8')
    none.write('factory.yaml', text.slice(0, text.indexOf('blueprint:')))
    expect(none.load()).toMatchObject({ workflow: undefined, notYet: [{ message: expect.stringContaining('no blueprint') }] })

    const shared = copyExample('simple')
    shared.write('factory.yaml', `${text.slice(0, text.indexOf('blueprint:'))}blueprint:\n  extends: warp/delivery@1\n`)
    expect(shared.load().notYet).toEqual([expect.objectContaining({ message: expect.stringContaining('shared blueprints') })])
  })

  it('ignores hidden files and folders the spec does not name', () => {
    const factory = copyExample('simple')
    factory.write('workers/.DS_Store', 'x')
    factory.write('docs/notes.md', 'x')
    mkdirSync(factory.file('.git'))
    expect(factory.load().notYet).toEqual([])
  })
})

it('keeps the copied spec schemas unchanged', () => {
  const sums = ['common', 'factory', 'import', 'worker'].map((name) => {
    const file = path.join(import.meta.dirname, '..', '..', 'src', 'factory', 'spec', `${name}.schema.json`)
    return createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12)
  })
  expect(sums).toEqual(['e5cdc4afe10b', '35a1481c3728', 'fc3f08d0489b', '22eedc037b23'])
})
