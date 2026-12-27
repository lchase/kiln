import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AgentLine, VisitActivity } from '../task.js'

/** How many of the newest lines are given. */
const MAX_LINES = 500
const MAX_TEXT = 4_000
const OUTPUT_LINES = 40

type Fields = Record<string, unknown>

/** What the agent of one visit did so far, from the files that yak writes while it runs. `clean` takes out secrets. */
export function readActivity(runDir: string, steps: { setup: string; agent: string }, clean: (text: string) => string): VisitActivity {
  const file = path.join(runDir, 'sessions', `${steps.agent}.jsonl`)
  if (!existsSync(file)) return { phase: phaseIn(textOf(path.join(runDir, 'journal.jsonl')), steps), lines: [], left: 0 }
  const all = linesOf(textOf(file))
  const cut = (text: string) => shorten(clean(text))
  return {
    phase: 'working',
    lines: all.slice(-MAX_LINES).map(({ text, output, ...line }) => ({ ...line, text: cut(text), ...(output ? { output: endOf(clean(output)) } : {}) })),
    left: Math.max(0, all.length - MAX_LINES),
    lastAt: statSync(file).mtime.toISOString(),
  }
}

/** Before the agent says anything, it is still being started, or waits for the repository's own setup. */
function phaseIn(journal: string, steps: { setup: string }): VisitActivity['phase'] {
  const started = recordsIn(journal).filter(({ t }) => t === 'step.started')
  return started.at(-1)?.stepId === steps.setup ? 'setup' : 'starting'
}

/** Each thing that was said or done, from a session with one message of Claude Code per line. */
export function linesOf(session: string): AgentLine[] {
  const lines: AgentLine[] = []
  const calls = new Map<unknown, AgentLine>()
  let root = ''
  for (const record of recordsIn(session)) {
    if (record.type === 'system' && record.subtype === 'init' && typeof record.cwd === 'string') root = record.cwd
    if (record.type !== 'assistant' && record.type !== 'user') continue
    const helper = record.parent_tool_use_id ? { isHelper: true as const } : {}
    for (const block of blocksOf(record.message)) {
      if (record.type === 'assistant' && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        lines.push({ text: block.text.trim(), isSaid: true, ...helper })
      } else if (record.type === 'assistant' && block.type === 'tool_use') {
        const line = { ...describeCall(String(block.name), (block.input ?? {}) as Fields, root), ...helper }
        lines.push(line)
        calls.set(block.id, line)
      } else if (record.type === 'user' && block.type === 'tool_result') {
        const line = calls.get(block.tool_use_id)
        if (!line) continue
        if (block.is_error === true) line.hasFailed = true
        // What a file or a search holds is long and says little. What a command printed is worth a look, and so is an error.
        if (line.isCommand || line.hasFailed) line.output = textIn(block.content)
      }
    }
  }
  return lines
}

/** What a tool was used for, in words. */
function describeCall(tool: string, input: Fields, root: string): AgentLine {
  const field = (name: string) => (typeof input[name] === 'string' ? input[name] : '')
  const file = withoutRoot(field('file_path'), root)
  switch (tool) {
    case 'Read':
      return { text: `Read ${file}` }
    case 'Write':
      return { text: `Wrote ${file}` }
    case 'Edit':
      return { text: `Changed ${file}` }
    case 'Bash':
      return { text: withoutRoot(field('command').replace(`cd ${root} && `, ''), root), isCommand: true }
    case 'Grep':
    case 'Glob':
      return { text: `Searched for ${field('pattern')}${field('path') ? ` in ${withoutRoot(field('path'), root)}` : ''}` }
    case 'Skill':
      return { text: `Opened the skill ${field('skill')}` }
    case 'Task':
    case 'Agent':
      return { text: `Started an agent: ${field('description') || 'no description'}` }
    case 'StructuredOutput':
      return { text: 'Handed in its result' }
    default:
      return { text: `Used ${tool}` }
  }
}

/** Paths inside the repository are shorter without the folder it is in. */
const withoutRoot = (text: string, root: string) => (root.length > 1 ? text.replaceAll(`${root}/`, '') : text)

function blocksOf(message: unknown): Fields[] {
  const content = (message as { content?: unknown } | undefined)?.content
  return Array.isArray(content) ? content.filter((block): block is Fields => typeof block === 'object' && block !== null) : []
}

function textIn(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  return blocksOf({ content })
    .flatMap(({ text }) => (typeof text === 'string' ? [text] : []))
    .join('\n')
    .trim()
}

function recordsIn(text: string): Fields[] {
  return text.split('\n').flatMap((line) => {
    try {
      const record: unknown = JSON.parse(line)
      return typeof record === 'object' && record !== null ? [record as Fields] : []
    } catch {
      // Empty, or still being written.
      return []
    }
  })
}

const textOf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '')
const shorten = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text)

/** Errors come last, so the end is what matters. */
function endOf(output: string): string {
  const end = output.split('\n').slice(-OUTPUT_LINES).join('\n').slice(-MAX_TEXT)
  return end.length < output.length ? `…\n${end}` : end
}
