import { describe, expect, it } from 'vitest'
import type { WorkStage } from '../../src/factory/types.js'
import { nextStep } from '../../src/run/next.js'
import { stagePrompt } from '../../src/run/prompt.js'
import { visitWorkflow } from '../../src/run/visit.js'
import type { HistoryEntry, Task } from '../../src/store.js'

const stage = (name: string, to: string, more: Partial<WorkStage> = {}): WorkStage => ({
  kind: 'work', name, worker: 'w', prompt: `Do ${name}.`, artifacts: [], gates: [], to: [{ to, otherwise: false }], ...more,
})
const entry = (event: object) => ({ position: 1, taskId: 1, at: '', ...event }) as HistoryEntry
const plan = entry({ type: 'visit.finished', visit: 'plan#1', output: { plan: { steps: ['one'] } } })

describe('stagePrompt', () => {
  it('holds the worker, the stage, the task and what came before', () => {
    const text = stagePrompt(
      { title: 'Fix export', text: 'It does nothing.' } as Task,
      { name: 'w', role: 'implement', prompt: 'You write code.' },
      stage('build', 'end', { inputs: 'The plan.', outputs: 'A commit.' }),
      [plan],
    )
    for (const part of ['You write code.', 'Do build.', 'The plan.', 'Fix export', 'It does nothing.', '"one"', 'A commit.']) {
      expect(text).toContain(part)
    }
  })
})

describe('stagePrompt in a later round', () => {
  const text = stagePrompt(
    { title: 'Fix export', text: '' } as Task,
    { name: 'w', role: 'implement', prompt: 'You write code.' },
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

describe('visitWorkflow', () => {
  it('keeps braces in a ticket from being read as a yak placeholder', async () => {
    const wf = visitWorkflow({ stage: stage('build', 'end'), prompt: 'Render {{ name }} and {{{x}}}' }) as {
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
