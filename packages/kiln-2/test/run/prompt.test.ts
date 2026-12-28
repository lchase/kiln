import { Ajv } from 'ajv'
import { describe, expect, it } from 'vitest'
import type { Skill, WorkStage } from '../../src/factory/types.js'
import { nextStep } from '../../src/run/next.js'
import { stagePrompt } from '../../src/run/prompt.js'
import { visitWorkflow } from '../../src/run/visit.js'
import type { HistoryEntry, Task } from '../../src/store.js'

const stage = (name: string, to: string, more: Partial<WorkStage> = {}): WorkStage => ({
  kind: 'work', name, worker: 'w', prompt: `Do ${name}.`, artifacts: [], checks: [], skills: [], maxQuestions: 3, gates: [], to: [{ to, otherwise: false }], ...more,
})
const entry = (event: object) => ({ position: 1, taskId: 1, at: '', ...event }) as HistoryEntry
const plan = entry({ type: 'visit.finished', visit: 'plan#1', output: { plan: { steps: ['one'] } } })

describe('stagePrompt', () => {
  it('holds the worker, the stage, the task and what came before', () => {
    const text = stagePrompt(
      { title: 'Fix export', text: 'It does nothing.' } as Task,
      { name: 'w', role: 'implement', prompt: 'You write code.', skills: [] },
      stage('build', 'end', { inputs: 'The plan.', outputs: 'A commit.' }),
      [plan],
    )
    for (const part of ['You write code.', 'Do build.', 'The plan.', 'Fix export', 'It does nothing.', '"one"', 'A commit.']) {
      expect(text).toContain(part)
    }
    expect(text).not.toContain('Releases')
  })

  it('names the releases that the task waited for', () => {
    const text = stagePrompt({ title: 'Fix export', text: '' } as Task, { name: 'w', role: 'implement', prompt: '', skills: [] }, stage('build', 'end'), [], {}, false, false, undefined, undefined, ['"API" in me/api: 1.4.0'])
    expect(text).toContain('## Releases that this needs')
    expect(text).toContain('- "API" in me/api: 1.4.0')
  })
})

describe('stagePrompt in a later round', () => {
  const text = stagePrompt(
    { title: 'Fix export', text: '' } as Task,
    { name: 'w', role: 'implement', prompt: 'You write code.', skills: [] },
    stage('build', 'end'),
    [
      entry({ type: 'visit.finished', visit: 'work#1/test#1', output: { tests: { failed: 5 } } }),
      entry({ type: 'visit.finished', visit: 'work#1/test#2', output: { tests: { failed: 2 } } }),
      entry({ type: 'approval.answered', visit: 'plan#1/ok', answer: 'revise', note: 'Too long.' }),
    ],
    { sentBack: { from: 'work#1/test#2', reason: 'Any test fails.' }, retryOf: { visit: 'build#1', reason: 'It ran out of time.' }, note: 'Try the small fix.' },
  )

  it('says who sent it back and why', () => {
    expect(text).toContain('work#1/test#2 sent it back: Any test fails.')
    expect(text).toContain('Sent back, with this note: Too long.')
  })

  it('says that a try before it failed, and what you want it to know', () => {
    expect(text).toContain('build#1 failed: It ran out of time.')
    expect(text).toContain('Try the small fix.')
  })

  it('leaves out results of earlier rounds', () => {
    expect(text).toContain('"failed": 2')
    expect(text).not.toContain('"failed": 5')
  })
})

describe('skills', () => {
  const [implement, tdd] = ['implement', 'tdd'].map((name) => ({ name, dir: `skills/${name}` })) as [Skill, Skill]
  const promptFor = (more: Partial<WorkStage>) =>
    stagePrompt({ title: 'Fix export', text: '' } as Task, { name: 'w', role: 'implement', prompt: 'You write code.', skills: [] }, stage('build', 'end', more), [])

  it('starts with the lead skill and names only the others', () => {
    const text = promptFor({ lead: implement, skills: [tdd] })
    expect(text).toMatch(/^\/kiln:implement You write code\./)
    expect(text).toContain('You can use `kiln:tdd`.')
    expect(text).toContain('These rules come before anything a skill says.')
  })

  it('tells an agent that it can start others, also when it has only the lead skill', () => {
    expect(promptFor({ lead: implement, skills: [] })).toContain('at most 8 at a time')
    expect(promptFor({ skills: [tdd] })).toContain('at most 8 at a time')
  })

  it('says nothing about skills without any', () => {
    expect(promptFor({})).toMatch(/^You write code\./)
    expect(promptFor({})).not.toMatch(/skill/i)
  })
})

describe('questions', () => {
  const answered = [
    entry({ type: 'question.asked', visit: 'build#1', question: 'CSV or JSON?', options: ['CSV', 'JSON'] }),
    entry({ type: 'question.answered', visit: 'build#1', answer: 'CSV', by: 'lawrence' }),
  ]
  const promptFor = (arrival: object, mayAsk: boolean) =>
    stagePrompt({ title: 'Fix export', text: '' } as Task, { name: 'w', role: 'implement', prompt: '', skills: [] }, stage('build', 'end'), answered, arrival, mayAsk)

  it('gives the answer to the stage that asked, which goes on, and to every later one', () => {
    expect(promptFor({ answered: true }, true)).toMatch(/Don't start over[\s\S]*CSV or JSON\?\n\nThe answer: CSV/)
    const later = promptFor({}, true)
    expect(later).toContain('The answer: CSV')
    expect(later).not.toContain("Don't start over")
  })

  it('offers to ask only while the stage may', () => {
    expect(promptFor({}, true)).toContain('stop and answer with only "question"')
    expect(promptFor({}, false)).not.toContain('"question"')
  })

  const schemaOf = (mayAsk: boolean, more: Partial<WorkStage> = {}) => {
    const wf = visitWorkflow({ stage: stage('build', 'end', more), prompt: '', mayAsk }) as { steps: { agent: { schema: { inline: object } } }[] }
    return new Ajv({ strict: false }).compile(wf.steps[0]!.agent.schema.inline)
  }

  it('takes a result or a question, and never both or neither', () => {
    const isValid = schemaOf(true)
    const question = { text: 'CSV or JSON?', options: ['CSV', 'JSON'] }
    expect([{ text: 'Done.' }, { question }].map((answer) => isValid(answer))).toEqual([true, true])
    expect([{}, { text: 'Done.', question }, { question: { ...question, options: ['CSV'] } }].map((answer) => isValid(answer))).toEqual([false, false, false])
    expect(schemaOf(false)({ question })).toBe(false)
  })

  it('takes all of several results, or a question alone', () => {
    const artifacts = ['change', 'reading'].map((name) => ({ name, file: `${name}.json`, schema: { type: 'object' } }))
    const question = { text: 'CSV or JSON?', options: ['CSV', 'JSON'] }
    const isValid = schemaOf(true, { artifacts })
    expect([{ change: {}, reading: {} }, { question }].map((answer) => isValid(answer))).toEqual([true, true])
    expect([{}, { change: {} }, { change: {}, question }, { change: {}, reading: {}, question }].map((answer) => isValid(answer))).toEqual([false, false, false, false])
    expect(schemaOf(false, { artifacts })({ change: {} })).toBe(false)
  })

  it("keeps the references inside a stage's own schema working", () => {
    const schema = { type: 'object', properties: { steps: { type: 'array', items: { $ref: '#/$defs/step' } } }, $defs: { step: { type: 'string' } } }
    const isValid = schemaOf(true, { artifacts: [{ name: 'plan', file: 'plan.json', schema }] })
    expect(isValid({ plan: { steps: ['one'] } })).toBe(true)
    expect(isValid({ plan: { steps: [1] } })).toBe(false)
  })
})

describe('visitWorkflow', () => {
  it('keeps braces in a ticket from being read as a yak placeholder', async () => {
    const wf = visitWorkflow({ stage: stage('build', 'end'), prompt: 'Render {{ name }} and {{{x}}}', mayAsk: true }) as {
      steps: { agent: { prompt: { inline: string } } }[]
    }
    const { inline } = wf.steps[0]!.agent.prompt
    expect(inline.replaceAll('{{"{{"}}', '{{')).toBe('Render {{ name }} and {{{x}}}')
    expect(inline).not.toMatch(/\{\{\s*name/)
  })
})

describe('nextStep', () => {
  const workflow = { worker: 'lead', parallel: false, start: [{ to: 'plan', otherwise: false }], stages: [stage('plan', 'build'), stage('build', 'end')] }
  const started = (visit: string) => entry({ type: 'visit.started', visit, runId: `run-${visit}` })

  it('follows the history through the workflow', () => {
    expect(nextStep(workflow, [])).toMatchObject({ type: 'start', visit: 'plan#1' })
    expect(nextStep(workflow, [started('plan#1')])).toMatchObject({ type: 'running', visit: 'plan#1', runId: 'run-plan#1' })
    expect(nextStep(workflow, [started('plan#1'), plan])).toMatchObject({ type: 'start', visit: 'build#1' })
    const built = entry({ type: 'visit.finished', visit: 'build#1', output: {} })
    expect(nextStep(workflow, [started('plan#1'), plan, started('build#1'), built])).toEqual({ type: 'done' })
  })
})
