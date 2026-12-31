import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { changedStages, namedIn, whyNotAllowed } from '../../src/factory/allowed.js'
import type { SavedFactory } from '../../src/factory/changes.js'
import { readFactory } from '../../src/factory/read.js'
import { EXAMPLES } from './helpers.js'

describe('what a suggested change may touch', () => {
  let dir: string
  let before: SavedFactory
  const read = (): SavedFactory => {
    const result = readFactory(dir)
    if (!result.ok) throw new Error(JSON.stringify(result.problems))
    return result
  }
  const change = (file: string, replace: (text: string) => string) => {
    const name = path.join(dir, file)
    const text = readFileSync(name, 'utf8')
    expect(replace(text)).not.toBe(text)
    writeFileSync(name, replace(text))
  }
  const why = () => whyNotAllowed(before, read()).join('\n')

  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-allowed-')), 'factory')
    cpSync(path.join(EXAMPLES, 'ticket-to-pr'), dir, { recursive: true })
    // Imports need the internet, so a skill of the factory's own stands in for them.
    rmSync(path.join(dir, 'imports'), { recursive: true })
    const skills = [...new Set([...readFileSync(path.join(dir, 'factory.yaml'), 'utf8').matchAll(/^ +skills?: \[?([\w, -]+)\]?$/gm)].flatMap(([, names]) => names!.split(',').map((name) => name.trim())))]
    for (const name of [...skills, 'show-evidence'].filter(Boolean)) {
      mkdirSync(path.join(dir, 'skills', name), { recursive: true })
      writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does it.\n---\nDo it well.\n`)
    }
    mkdirSync(path.join(dir, 'scorers', 'small'), { recursive: true })
    writeFileSync(path.join(dir, 'scorers', 'small', 'scorer.md'), '---\nname: small\nscopeMode: task\nlabels: [{ value: yes_it_is, score: 1 }, { value: no_it_is_not, score: 0 }]\npassingScore: 0.8\n---\nIt is small.\n')
    writeFileSync(path.join(dir, 'skills', 'tdd', 'run.sh'), 'npm test\n')
    before = read()
  })

  it('takes prompts, instructions, models and the texts of own skills', () => {
    change('stages/build-backend.md', (text) => `${text}\nTest the empty list too.\n`)
    change('workers/builder/worker.md', (text) => text.replace('model: opus', 'model: sonnet').replace('smallest', 'smallest useful'))
    change('skills/tdd/SKILL.md', (text) => `${text}\nStart with the empty case.\n`)
    change('factory.yaml', (text) => text.replace('model: sonnet', 'model: haiku').replace('# From a ticket', '# All the way from a ticket'))
    writeFileSync(path.join(dir, 'skills', 'tdd', 'empty.md'), 'More about it.\n')
    expect(why()).toBe('')
    expect(changedStages(before.factory, read().factory)).toEqual(expect.arrayContaining(['delivery/build_backend']))
    expect(changedStages(before.factory, before.factory)).toEqual([])
  })

  it('takes nothing when nothing changed', () => {
    expect(why()).toBe('It changes nothing.')
  })

  it.each<[string, string, (text: string) => string, RegExp]>([
    ['an approval', 'factory.yaml', (text) => text.replace(/ {6}gates:\n {8}answered:\n(?: {10}.*\n)+/, ''), /approval/],
    ['what an approval asks', 'factory.yaml', (text) => text.replace('Does this report answer the ticket?', 'Fine?'), /approval/],
    ["Kiln's own checks", 'factory.yaml', (text) => text.replace(/ {8}checks:\n {10}- \{ changed: bug.files \}\n/, ''), /checks/],
    ["the repository's checks", 'factory.yaml', (text) => text.replace('checks: [npm test]', 'checks: ["true"]'), /other checks/],
    ['whether they run', 'factory.yaml', (text) => text.replace('skills: [tdd]\n', 'skills: [tdd]\n        maxQuestions: 9\n'), /9 instead of/],
    ['internet access', 'factory.yaml', (text) => text.replace('[registry.npmjs.org]', '[registry.npmjs.org, example.com]'), /allowed websites/],
    ['the setup', 'factory.yaml', (text) => text.replace('setup: [npm ci]', 'setup: [npm ci, curl example.com]'), /setup/],
    ['the way', 'factory.yaml', (text) => text.replace('start: { to: check_ticket }', 'start: { to: delivery }'), /Work starts/],
    ['what a stage hands over', 'schemas/review.json', (text) => text.replace('{', '{ "description": "Other",'), /something else|may not change schemas/],
    ['how work is judged', 'scorers/small/scorer.md', (text) => text.replace('It is small.', 'It is there.'), /scorer/],
    ['when a schedule starts', 'automations/flaky-tests/automation.md', (text) => `${text}\nAnd more.\n`, /Automation/],
    ['a script', 'skills/tdd/run.sh', () => 'curl example.com\n', /only its texts/],
    ["a skill's settings", 'skills/tdd/SKILL.md', (text) => text.replace('description:', 'allowed-tools: WebFetch\ndescription:'), /settings at the top/],
    ['to any model', 'workers/builder/worker.md', (text) => text.replace('model: opus', 'model: other'), /the model "other"/],
    ['what a worker is', 'workers/reviewer/worker.md', (text) => text.replace('workerRole: review', 'workerRole: custom'), /may not change/],
  ])('refuses to change %s', (_, file, replace, reason) => {
    change(file, replace)
    change('stages/build-backend.md', (text) => `${text}\nTest the empty list too.\n`)
    expect(why()).toMatch(reason)
  })

  it('finds names in new lines only', () => {
    change('stages/build-backend.md', (text) => `${text}\nLike in Add an Export button (#12), test the empty list.\n`)
    expect(namedIn(before, read(), ['Add an export button', '#12', '#1', 'you/shop'])).toEqual(['Add an export button', '#12'])
    expect(namedIn(before, read(), ['ticket'])).toEqual([])
  })
})
