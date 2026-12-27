import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { linesOf, readActivity } from '../../src/run/activity.js'

const session = (...messages: object[]) => messages.map((message) => `${JSON.stringify(message)}\n`).join('')
const init = { type: 'system', subtype: 'init', cwd: '/workspace' }
const says = (text: string, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'text', text }] } })
const uses = (id: string, name: string, input: object, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } })
const gets = (id: string, content: unknown, isError = false) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } })

describe('what an agent did', () => {
  it('names each thing in words, with paths as the repository has them', () => {
    const lines = linesOf(
      session(
        init,
        says(' I start with the test. '),
        uses('1', 'Read', { file_path: '/workspace/src/a.ts' }),
        uses('2', 'Edit', { file_path: '/workspace/src/a.ts' }),
        uses('3', 'Write', { file_path: '/tmp/note.txt' }),
        uses('4', 'Grep', { pattern: 'save', path: '/workspace/src' }),
        uses('5', 'Skill', { skill: 'kiln:tdd' }),
        uses('6', 'Task', { description: 'Look for bugs' }),
        uses('7', 'Read', { file_path: '/workspace/src/b.ts' }, '6'),
        uses('8', 'StructuredOutput', {}),
        uses('9', 'Other', {}),
      ),
    )
    expect(lines.map(({ text }) => text)).toEqual([
      'I start with the test.', 'Read src/a.ts', 'Changed src/a.ts', 'Wrote /tmp/note.txt', 'Searched for save in src',
      'Opened the skill kiln:tdd', 'Started an agent: Look for bugs', 'Read src/b.ts', 'Handed in its result', 'Used Other',
    ])
    expect(lines[0]).toEqual({ text: 'I start with the test.', isSaid: true })
    expect(lines.filter(({ isHelper }) => isHelper).map(({ text }) => text)).toEqual(['Read src/b.ts'])
  })

  it('keeps what a command printed and any error, but not what a file holds', () => {
    const lines = linesOf(
      session(
        init,
        uses('1', 'Bash', { command: 'cd /workspace && npm test' }),
        gets('1', [{ type: 'text', text: '1 failed' }], true),
        uses('2', 'Read', { file_path: '/workspace/a.ts' }),
        gets('2', 'const a = 1'),
        uses('3', 'Read', { file_path: '/workspace/gone.ts' }),
        gets('3', 'No such file', true),
      ),
    )
    expect(lines).toEqual([
      { text: 'npm test', isCommand: true, hasFailed: true, output: '1 failed' },
      { text: 'Read a.ts' },
      { text: 'Read gone.ts', hasFailed: true, output: 'No such file' },
    ])
  })

  it('skips a line that is still being written, and thoughts and other messages', () => {
    const thinks = { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Hm.' }] } }
    expect(linesOf(`${session(init, thinks, { type: 'result' }, says('Hi'))}{"type":"assis`)).toEqual([{ text: 'Hi', isSaid: true }])
  })
})

describe('the files of a run', () => {
  const steps = { setup: 'setup', agent: 'work' }
  const run = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-activity-'))
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      writeFileSync(path.join(dir, name), text)
    }
    return dir
  }
  const same = (text: string) => text

  it('says what runs before the agent does', () => {
    const started = (stepId: string) => session({ t: 'step.started', stepId })
    expect(readActivity(run({}), steps, same)).toEqual({ phase: 'starting', lines: [], left: 0 })
    expect(readActivity(run({ 'journal.jsonl': started('setup') }), steps, same).phase).toBe('setup')
    expect(readActivity(run({ 'journal.jsonl': started('setup') + started('work') }), steps, same).phase).toBe('starting')
  })

  it('gives the newest 500 lines, the end of long output, and no secrets', () => {
    const dir = run({
      'sessions/work.jsonl': session(...Array.from({ length: 505 }, (_, n) => says(`secret ${n}`)), uses('1', 'Bash', { command: 'echo secret' }), gets('1', `${'line\n'.repeat(100)}secret end`)),
    })
    const activity = readActivity(dir, steps, (text) => text.replaceAll('secret', '[redacted]'))
    expect(activity).toMatchObject({ phase: 'working', left: 6, lastAt: expect.any(String) })
    expect(activity.lines).toHaveLength(500)
    expect(activity.lines[0]?.text).toBe('[redacted] 6')
    const last = activity.lines.at(-1)
    expect(last?.text).toBe('echo [redacted]')
    expect(last?.output).toMatch(/^…\nline\n[^]*\[redacted\] end$/)
    expect(last?.output?.split('\n')).toHaveLength(41)
  })
})
