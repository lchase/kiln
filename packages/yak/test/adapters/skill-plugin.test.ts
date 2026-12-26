import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClaudeCodeAdapter } from '../../src/adapters/claude-code.js'
import { prepareSkillPlugin } from '../../src/adapters/skill-dirs.js'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'yak-skill-plugin-'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function addSkill(dir: string, name: string, text: string, settings = ''): void {
  mkdirSync(path.join(root, dir, name), { recursive: true })
  writeFileSync(path.join(root, dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: About ${text}\n${settings}---\n\n${text}\n`)
}

describe('prepareSkillPlugin', () => {
  it('offers the first skill of each name, and only the named ones', () => {
    addSkill('own', 'tdd', 'OWN')
    addSkill('shared', 'tdd', 'SHARED')
    addSkill('shared', 'review', 'SHARED')
    mkdirSync(path.join(root, 'shared', 'not-a-skill'))
    const dirs = [path.join(root, 'own'), path.join(root, 'shared')]

    const all = prepareSkillPlugin('kiln', dirs)
    const some = prepareSkillPlugin('kiln', dirs, ['review'])
    const none = prepareSkillPlugin('kiln', dirs, [])
    expect(all.names).toEqual(['kiln:tdd', 'kiln:review'])
    expect(some.names).toEqual(['kiln:review'])
    expect(none).toMatchObject({ names: [], plugins: [], mountPaths: [] })
    for (const search of [all, some, none]) search.cleanup()
  })
})

/** The real Claude Code against a stand-in for its API, which only looks at what the model would be told. */
describe('Claude Code with a skill plugin', () => {
  let server: Server
  let requests: string[]

  beforeEach(async () => {
    requests = []
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk: Buffer) => (body += chunk))
      req.on('end', () => {
        requests.push(body)
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'only a test' } }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    for (const name of Object.keys(process.env)) if (/^CLAUDE|^ANTHROPIC/.test(name)) vi.stubEnv(name, undefined)
    vi.stubEnv('ANTHROPIC_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-key')
    vi.stubEnv('NO_PROXY', '127.0.0.1')
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(root, 'claude'))
    addSkill('repo/.claude/skills', 'implement', 'REPO-IMPLEMENT')
    addSkill('repo/.claude/skills', 'deploy', 'REPO-DEPLOY')
    addSkill('skills', 'implement', 'OUR-IMPLEMENT', 'disable-model-invocation: true\n')
    addSkill('skills', 'tdd', 'OUR-TDD')
  })

  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it.each([
    { tools: ['Read', 'Skill'], seesOthers: true },
    { tools: ['Read'], seesOthers: false },
  ])('starts with the lead skill and never shows the checkout\'s own, with the tools $tools', async ({ tools, seesOthers }) => {
    const adapter = new ClaudeCodeAdapter(path.join(root, 'run'), 'work', undefined, [path.join(root, 'skills')], undefined, 'kiln')
    const run = adapter.run({
      prompt: '/kiln:implement Task one: "quotes",\n$1 and `code`',
      cwd: path.join(root, 'repo'),
      tools,
      schema: { type: 'object', properties: { text: { type: 'string' } } },
      signal: new AbortController().signal,
    })
    await expect(run).rejects.toThrow('only a test')

    const seen = requests.find((body) => body.includes('StructuredOutput')) ?? ''
    const { messages } = JSON.parse(seen) as { messages: unknown }
    expect(JSON.stringify(messages)).toContain('OUR-IMPLEMENT')
    expect(JSON.stringify(messages)).toContain(JSON.stringify('Task one: "quotes",\n$1 and `code`').slice(1, -1))
    expect(seen.includes('About OUR-TDD')).toBe(seesOthers)
    expect(seen).not.toContain('REPO-')
  }, 60_000)
})
