import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readAgent } from '../../src/run/visit.js'

const init = (model: string, version: string) => ({ type: 'system', subtype: 'init', model, claude_code_version: version })
const said = (model: string, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { model } })
const read = (...lines: (object | string)[]) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'kiln2-agent-')), 'work.jsonl')
  writeFileSync(file, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n'))
  return readAgent(file)
}

it('takes the model that answered, not the one that was asked for or that a helper used', () => {
  expect(read(init('sonnet', '2.1.0'), said('claude-haiku', 'tool-1'), said('claude-sonnet'), said('<synthetic>'), { type: 'result' })).toEqual({
    models: ['claude-sonnet'], claudeCode: '2.1.0',
  })
})

it('counts the agents that it started, and names the other models', () => {
  const started = { type: 'system', subtype: 'task_started', task_type: 'local_agent' }
  const shell = { ...started, task_type: 'local_bash' }
  expect(read(init('opus', '1'), said('opus'), started, started, shell, { type: 'result', modelUsage: { opus: {}, sonnet: {} } })).toEqual({
    models: ['opus'], claudeCode: '1', helpers: { count: 2, models: ['sonnet'] },
  })
})

it('names every model when it changed', () => {
  expect(read(init('a', '1'), said('a'), said('b'), said('a'))).toEqual({ models: ['a', 'b'], claudeCode: '1' })
})

it('reads a session that was cut off before the first answer', () => {
  expect(read(init('a', '1'), '{"type":"assis')).toEqual({ models: ['a'], claudeCode: '1' })
})

it('says nothing without a session', () => {
  expect(readAgent('/nowhere/work.jsonl')).toBeUndefined()
  expect(read('')).toBeUndefined()
})
