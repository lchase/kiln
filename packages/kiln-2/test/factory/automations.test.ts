import { describe, expect, it } from 'vitest'
import { enterBy } from '../../src/factory/automations.js'
import { describeFactory } from '../../src/factory/describe.js'
import { formatProblem } from '../../src/factory/problem.js'
import { copyExample } from './helpers.js'

const REPO = 'your-name/your-repo'
const FILE = 'automations/bugs/automation.md'

const text = (settings: string, prompt = 'These are small.') => `---\n${settings}\n---\n${prompt}\n`
const issues = (labels = '[bug]', more = '') => `triggers:\n  - provider: github\n    event: issue_labeled\n    filter: { labels: ${labels}${more} }`

function factoryWith(files: Record<string, string>, example: 'simple' | 'ticket-to-pr' = 'simple') {
  const factory = copyExample(example)
  for (const [name, content] of Object.entries(files)) factory.write(`automations/${name}/automation.md`, content)
  return factory
}
const problemsOf = (settings: string) => factoryWith({ bugs: text(settings) }).problems()
const notYetOf = (settings: string) => factoryWith({ bugs: text(settings) }).load().notYet.map(formatProblem)

describe('automations', () => {
  it('say what to look for, where it starts and how many a day', () => {
    const factory = factoryWith({
      bugs: text(`stage: build\n${issues('[bug, crash]', ', repos: [Your-Name/Your-Repo], skip_bots: all')}\nx-kiln: { newTasksPerDay: 3 }`),
      later: text(`enabled: false\n${issues('{ in: [later] }')}`, ''),
    }).load()

    expect(factory.notYet).toEqual([])
    expect(factory.automations).toEqual([
      { name: 'bugs', enabled: true, event: 'issue_labeled', stage: 'build', labels: ['bug', 'crash'], repositories: [REPO], newTasksPerDay: 3, prompt: 'These are small.' },
      { name: 'later', enabled: false, event: 'issue_labeled', labels: ['later'], prompt: '' },
    ])
    expect(describeFactory(factory)).toContain(`bugs: issues labeled bug or crash in ${REPO}, from the stage build`)
    expect(describeFactory(factory)).toContain('later (turned off): issues labeled later, from the start')
  })

  it('can start at set times, in a time zone of their own', () => {
    const at = (cron: string, more = '') => `triggers:\n  - { provider: schedule, event: cron_fired, schedule: { cron: "${cron}" } }\n${more}`
    const factory = factoryWith({ bugs: text(at('0 7 * * 1', 'x-kiln: { timeZone: America/Denver }')), other: text(at('@daily')) }).load()
    expect(factory.notYet).toEqual([])
    expect(factory.automations.map(({ event, schedule }) => ({ event, schedule }))).toEqual([
      { event: 'cron_fired', schedule: { cron: '0 7 * * 1', timeZone: 'America/Denver' } }, { event: 'cron_fired', schedule: { cron: '@daily', timeZone: 'UTC' } },
    ])
    expect(describeFactory(factory)).toContain('bugs: at set times, 0 7 * * 1 (America/Denver), from the start')

    expect(problemsOf(at('0 25 * * *'))).toEqual([expect.stringMatching(/:3: .*"25" isn't right for the hour/)])
    expect(problemsOf(at('@daily', 'x-kiln: { timeZone: Mountain }'))).toEqual([expect.stringMatching(/"Mountain" isn't a time zone/)])
    expect(problemsOf('triggers:\n  - { provider: schedule, event: cron_fired }')).toEqual([expect.stringMatching(/needs "schedule" with "cron"/)])
    expect(problemsOf(`${issues()}\nx-kiln: { timeZone: local }`)).toEqual([expect.stringMatching(/only works for a schedule/)])
    expect(factoryWith({ bugs: text(at('@daily'), '') }).problems()).toEqual([expect.stringMatching(/needs a text below the settings/)])
  })

  it('can name the bots whose issues count, by names that only bots can have', () => {
    const trust = (bots: string, filter = '') => `${issues('[scan]', filter)}\nx-kiln: { trustedBots: ${bots} }`
    const factory = factoryWith({ bugs: text(trust('["scanner[bot]"]')) }).load()
    expect(factory.automations[0]).toMatchObject({ trustedBots: ['scanner[bot]'] })
    expect(describeFactory(factory)).toContain('issues labeled scan, also those by scanner[bot], from the start')
    expect(problemsOf(trust('[scanner]'))).toEqual([expect.stringContaining('"scanner" must end with "[bot]"')])
    expect(problemsOf(trust('["scanner[bot]"]', ', skip_bots: all'))).toEqual([expect.stringContaining('would leave out the bots that "trustedBots" names')])
    expect(problemsOf(`triggers:\n  - { provider: github, event: pull_request_review_requested }\nx-kiln: { trustedBots: ["scanner[bot]"] }`)).toEqual([expect.stringContaining('only works for issues')])
    expect(notYetOf(issues('[scan]', ', skip_bots: none'))).toEqual([expect.stringContaining('Name those that you trust under x-kiln.trustedBots')])
    // The first one leaves the bot's issues to the second, so both have something to do.
    expect(factoryWith({ a: text(issues('[scan]')), b: text(trust('["scanner[bot]"]')) }).load().automations).toHaveLength(2)
  })

  it('can look for review requests, by your name or also that of a team', () => {
    const reviews = (filter = '') => text(`stage: build\ntriggers:\n  - provider: github\n    event: pull_request_review_requested\n    filter: { ${filter} }`, '')
    const factory = factoryWith({ bugs: text(issues()), core: reviews('reviewer_teams: [core], skip_bots: all') }).load()
    expect(factory.notYet).toEqual([])
    expect(factory.automations[1]).toEqual({ name: 'core', enabled: true, event: 'pull_request_review_requested', stage: 'build', labels: [], teams: ['core'], prompt: '' })
    expect(describeFactory(factory)).toContain('core: pull requests that ask for your review, or that of core, from the stage build')
    // Labels and names of people are for later.
    expect(factoryWith({ bugs: reviews('labels: [x], reviewers: [me]') }).load().notYet).toHaveLength(2)

    // The one with a team finds more, so only the other order leaves something for the second.
    expect(factoryWith({ a: reviews(), b: reviews('reviewer_teams: [core]') }).load().automations).toHaveLength(2)
    expect(factoryWith({ a: reviews('reviewer_teams: [core]'), b: reviews() }).problems()).toEqual([expect.stringContaining('would never get a pull request, because "a" looks for the same and comes first')])
  })

  it('can begin at a stage that nothing else leads to', () => {
    const factory = factoryWith({ reviews: text('stage: read_change\ntriggers:\n  - { provider: github, event: pull_request_review_requested }') })
    factory.write('stages/read-change.md', 'Read it.')
    factory.replace('factory.yaml', '    build:\n      worker: builder', `    read_change:
      worker: planner
      prompt: { file: stages/read-change.md }
      outputs: What the change does, and what is wrong with it.
      to:
        - { stage: end, when: Always., x-kiln: { otherwise: true, pullRequest: false, outcome: Reviewed } }
    build:\n      worker: builder`)
    expect(enterBy(factory.load(), 'reviews').workflow?.start).toEqual([{ to: 'read_change', otherwise: false }])
  })

  it('start the blueprint at their stage, and only for their tasks', () => {
    const factory = factoryWith({ bugs: text(`stage: build\n${issues()}`), rest: text(issues('[rest]')) }).load()

    expect(enterBy(factory, 'bugs').workflow?.start).toEqual([{ to: 'build', otherwise: false }])
    expect(enterBy(factory, 'rest')).toBe(factory)
    expect(enterBy(factory, undefined).workflow?.start).toMatchObject([{ to: 'plan' }])
    expect(() => enterBy(factory, 'gone')).toThrow('the factory has no automation "gone" any more')
  })

  it.each([
    ['an unknown key', `stag: build\n${issues()}`, `${FILE}:2: `],
    ['a stage that is not there', `stage: biuld\n${issues()}`, `${FILE}:2: `],
    ['a repository that is not in the factory', issues('[bug]', ', repos: [me/other]'), `${FILE}:5: `],
    ['no labels', 'triggers:\n  - provider: github\n    event: issue_labeled', `${FILE}:`],
    ['no trigger', 'stage: build', `${FILE}:`],
    ['a limit of nothing', `${issues()}\nx-kiln: { newTasksPerDay: 0 }`, `${FILE}:6: `],
    ['a label that GitHub cannot have', issues("['a,b']"), `${FILE}:5: `],
  ])('are refused with %s, and the line', (_, settings, start) => {
    const problems = problemsOf(settings)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(start)
  })

  it('are refused when an earlier one takes everything', () => {
    const problems = factoryWith({ a: text(issues('[bug, crash]')), b: text(issues('[Bug]')) }).problems()
    expect(problems).toEqual([expect.stringContaining('would never get an issue, because "a" has the same labels and comes first')])
    expect(factoryWith({ a: text(`enabled: false\n${issues()}`), b: text(issues()) }).load().automations).toHaveLength(2)
  })

  it('are refused at a stage that needs what an earlier one produces', () => {
    const problems = factoryWith({ bugs: text(`stage: reproduce\n${issues()}`) }, 'ticket-to-pr').problems()
    expect(problems).toContainEqual(expect.stringMatching(/automation\.md:2: .*work can't start here.*ticket\.criteria\.id/))
    const fine = factoryWith({ bugs: text(`stage: check_ticket\n${issues()}`) }, 'ticket-to-pr').problems()
    // Its skills aren't fetched in tests.
    expect(fine.filter((problem) => !problem.startsWith('imports/'))).toEqual([])
  })

  describe('for dependency updates', () => {
    const updates = (filter = 'authors: [dependabot]') => `triggers:\n  - provider: github\n    event: pull_request_opened\n    filter: { ${filter} }`
    const withChecks = (settings: string) => {
      const factory = factoryWith({ bugs: text(settings) })
      factory.replace('factory.yaml', '  - { owner: your-name, name: your-repo }', '  - { owner: your-name, name: your-repo, x-kiln: { checks: [npm test] } }')
      return factory
    }

    it('name the bots, and go through no stage unless they name one', () => {
      const factory = withChecks(updates('authors: { in: [dependabot] }, skip_bots: none')).load()
      expect(factory.notYet).toEqual([])
      expect(factory.automations).toMatchObject([{ event: 'pull_request_opened', authors: ['dependabot'], labels: [] }])
      expect(enterBy(factory, 'bugs').workflow).toMatchObject({ stages: [], start: [{ to: 'end' }] })
      expect(describeFactory(factory)).toContain('bugs: dependency updates by dependabot, to run the checks on them')
    })

    it('need bots, and checks to run', () => {
      expect(withChecks(updates('repos: [your-name/your-repo]')).problems()).toEqual([expect.stringContaining('needs "authors"')])
      expect(withChecks(updates('authors: [x], skip_bots: all')).problems()).toEqual([expect.stringContaining('would leave out the bots')])
      expect(problemsOf(updates())).toEqual([expect.stringMatching(/:3: .*your-name\/your-repo has no x-kiln\.checks/)])
      expect(problemsOf(`enabled: false\n${updates()}`)).toEqual([])
      expect(withChecks(`stage: build\n${updates()}`).problems()).toEqual([expect.stringContaining('no stage from "build" on has x-kiln.verdict')])
    })
  })

  it('need a folder each, with the file in it', () => {
    const factory = copyExample('simple')
    factory.write('automations/bugs.md', 'x')
    factory.write('automations/empty/notes.md', 'x')
    const problems = factory.problems().join('\n')
    expect(problems).toContain('automations/bugs.md: must be a folder')
    expect(problems).toContain('automations/empty/automation.md: is missing')
  })

  it.each([
    ['another event', 'triggers:\n  - provider: linear\n    event: cron_fired\n    schedule: { cron: "0 9 * * 1" }', ':4: '],
    ['another worker', `worker: builder\n${issues()}`, ':2: '],
    ['another filter', issues('[bug]', ', authors: [maria]'), ':5: '],
    ['a second trigger', `${issues()}\n  - provider: linear\n    event: issue_created`, ':6: '],
    ['a shared one', 'extends: "@acme/bugs"', ':2: '],
  ])('are not run yet with %s', (_, settings, line) => {
    const notYet = notYetOf(settings)
    expect(notYet).toHaveLength(1)
    expect(notYet[0]).toContain(line)
  })
})
