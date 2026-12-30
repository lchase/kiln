import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { changesBetween, workingsOf } from '../../src/factory/changes.js'
import { describeFactory } from '../../src/factory/describe.js'
import { readFactory } from '../../src/factory/read.js'
import { copyExample } from './helpers.js'

const scorer = (more = 'stages: [build]', body = 'The change is small.') => `---
name: Build quality
${more}
labels:
  - value: approve
    score: 1
    description: Ready to merge.
  - { value: block, score: 0 }
passingScore: 0.8
---
${body}
`
const FILE = 'scorers/build-quality/scorer.md'

it('reads what good work looks like, with the model for all scorers', () => {
  const simple = copyExample('simple')
  simple.write(FILE, scorer())
  simple.replace('factory.yaml', 'workerDefaults:', 'scorerDefaults:\n  model: haiku\nworkerDefaults:')
  expect(simple.load()).toMatchObject({
    notYet: [],
    scorers: [{ name: 'Build quality', stages: ['build'], model: 'haiku', samplingRate: 100, passingScore: 0.8, labels: [{ value: 'approve', score: 1, description: 'Ready to merge.' }, { value: 'block', score: 0 }], rubric: 'The change is small.' }],
  })
  simple.write(FILE, scorer('scopeMode: task\nmodel: opus\nsamplingRate: 25'))
  expect(describeFactory(simple.load())).toContain('Build quality: whole tasks, 25% of it, opus')
  const [whole] = simple.load().scorers
  expect(whole).toMatchObject({ model: 'opus', samplingRate: 25 })
  expect([whole!.stages, whole!.workers]).toEqual([undefined, undefined])
})

it('says what is wrong in one', () => {
  const problemsWith = (text: string) => {
    const example = copyExample('simple')
    example.write(FILE, text)
    return example.problems().join('\n')
  }
  expect(problemsWith(scorer('stages: [biuld]'))).toContain(`${FILE}:3: stages[1]: there is no stage "biuld"`)
  expect(problemsWith(scorer('workers: [nobody]'))).toContain('there is no worker "nobody"')
  expect(problemsWith(scorer('stages: [build]', ''))).toContain('needs a text below its settings')
  expect(problemsWith(scorer().replace('score: 0 }', 'score: 0.9 }'))).toContain('needs one with a score of at least "passingScore" and one with a lower score')
  expect(problemsWith(scorer().replace('value: block', 'value: approve'))).toContain('"approve" is there twice')
  expect(problemsWith(scorer('stages: [build]\nscopeMode: task'))).not.toBe('')
  expect(problemsWith('No settings')).toContain('must start with a block of settings')
  const two = copyExample('simple')
  two.write(FILE, scorer())
  two.write('scorers/other/scorer.md', scorer())
  expect(two.problems().join()).toContain('there is another scorer called "Build quality"')
  const group = copyExample('delivery')
  group.write(FILE, scorer('stages: [delivery]'))
  expect(group.problems().join()).toMatch(/"delivery" is made of other stages|there is no stage/)
})

it('counts a changed scorer as no other way to work', () => {
  const read = (text?: string) => {
    const { root } = copyExample('simple')
    if (text !== undefined) {
      mkdirSync(path.dirname(path.join(root, FILE)), { recursive: true })
      writeFileSync(path.join(root, FILE), text)
    }
    const result = readFactory(root)
    if (!result.ok) throw new Error('broken')
    return result
  }
  const [without, first, second] = [read(), read(scorer()), read(scorer('stages: [build]', 'The change is tiny.'))]
  expect(new Set([without, first, second].map(workingsOf)).size).toBe(1)
  expect(changesBetween(without, first)).toEqual([{ text: 'New scorer: Build quality', isSetup: true }])
  expect(changesBetween(first, second)).toEqual([{ text: 'The scorer Build quality is different', isSetup: true }])
  expect(changesBetween(second, without)).toEqual([{ text: 'Without the scorer Build quality', isSetup: true }])
})

it('can use the example in FACTORY.md', () => {
  const text = readFileSync(path.join(import.meta.dirname, '..', '..', 'FACTORY.md'), 'utf8')
  const example = copyExample('simple')
  example.write(FILE, /```markdown\n(---\nname: Build quality[\s\S]*?)```/.exec(text)![1]!)
  expect(example.load().scorers).toMatchObject([{ name: 'Build quality', samplingRate: 50, labels: [{}, {}, {}] }])
})
