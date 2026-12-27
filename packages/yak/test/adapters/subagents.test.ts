import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClaudeCodeAdapter } from '../../src/adapters/claude-code.js'

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: object }

/** One streamed answer of the API. */
function answer(res: ServerResponse, model: string, content: Block[]): void {
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  const isCall = content.some(({ type }) => type === 'tool_use')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  send('message_start', { message: { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 } } })
  content.forEach((block, index) => {
    const isText = block.type === 'text'
    send('content_block_start', { index, content_block: isText ? { type: 'text', text: '' } : { ...block, input: {} } })
    send('content_block_delta', { index, delta: isText ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
    send('content_block_stop', { index })
  })
  send('message_delta', { delta: { stop_reason: isCall ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })
  send('message_stop', {})
  res.end()
}

/** The real Claude Code against a stand-in for its API. The main agent starts three others, asks for them to run in the
 * background, and answers when it hears from them. */
describe('Claude Code with subagents', () => {
  let root: string
  let server: Server
  let atWork: number
  let mostAtWork: number
  let reports: number
  let subagentTools: string[][]
  let mainSaw: string

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'yak-subagents-'))
    mkdirSync(path.join(root, 'repo'))
    atWork = mostAtWork = reports = 0
    subagentTools = []
    mainSaw = ''
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk))
      req.on('end', () => {
        if (!req.url?.includes('/v1/messages') || req.url.includes('count_tokens')) return void res.writeHead(404).end('{}')
        const { model, messages, tools = [] } = JSON.parse(body) as { model: string; messages: unknown[]; tools?: { name: string }[] }
        const names = tools.map(({ name }) => name)
        const said = JSON.stringify(messages)
        if (!said.includes('MAIN-TASK')) {
          if (!said.includes('LENS-')) return answer(res, model, [{ type: 'text', text: 'ok' }])
          subagentTools.push(names)
          mostAtWork = Math.max(mostAtWork, ++atWork)
          return void setTimeout(() => {
            atWork--
            reports++
            answer(res, model, [{ type: 'text', text: 'REPORT' }])
          }, 700)
        }
        if (!names.includes('StructuredOutput')) return answer(res, model, [{ type: 'text', text: 'ok' }])
        if (!said.includes('toolu_1')) {
          const start = (n: number): Block => ({
            type: 'tool_use', id: `toolu_${n}`, name: names.includes('Agent') ? 'Agent' : 'Task',
            input: { description: `Lens ${n}`, prompt: `LENS-${n}`, subagent_type: 'general-purpose', run_in_background: true },
          })
          return answer(res, model, [start(1), start(2), start(3)])
        }
        mainSaw = said
        answer(res, model, said.includes('toolu_done') ? [{ type: 'text', text: 'done' }] : [{ type: 'tool_use', id: 'toolu_done', name: 'StructuredOutput', input: { text: `${reports} reports` } }])
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    for (const name of Object.keys(process.env)) if (/^CLAUDE|^ANTHROPIC/.test(name)) vi.stubEnv(name, undefined)
    vi.stubEnv('ANTHROPIC_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-key')
    vi.stubEnv('NO_PROXY', '127.0.0.1')
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'claude'))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const run = (max: number) =>
    new ClaudeCodeAdapter(path.join(root, 'run'), 'work', undefined, undefined, undefined, undefined, max).run({
      prompt: 'MAIN-TASK',
      cwd: path.join(root, 'repo'),
      tools: ['Read', 'Task'],
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      signal: new AbortController().signal,
    })

  it('runs them side by side, waits for all of them, and counts what they used', async () => {
    const { output, tokens } = await run(8)
    expect(output).toEqual({ text: '3 reports' })
    expect(mostAtWork).toBe(3)
    // 110 for each call: two of its own and one of each other agent.
    expect(tokens).toEqual({ input: 500, output: 50 })
    for (const names of subagentTools) expect(names.filter((name) => name === 'Agent' || name === 'Task')).toEqual([])
  }, 60_000)

  it('refuses more than the limit at a time', async () => {
    await run(2)
    expect(mostAtWork).toBe(2)
    expect(mainSaw).toMatch(/subagent limit/i)
  }, 60_000)
})
