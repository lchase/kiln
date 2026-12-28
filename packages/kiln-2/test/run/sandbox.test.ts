import { describe, expect, it } from 'vitest'
import type { WorkStage } from '../../src/factory/types.js'
import { checkSandbox, type Computer } from '../../src/run/sandbox.js'
import { visitWorkflow } from '../../src/run/visit.js'

const table = (...names: string[]) => ['NAME        SIZE', ...names.map((name) => `${name}   650 MB`), ''].join('\n')
const mac = (more: Partial<Computer> = {}): Computer => ({
  platform: 'darwin', arch: 'arm64', env: { CLAUDE_CODE_OAUTH_TOKEN: 'secret-token' }, run: async () => table('claude-code', 'kiln-agent'), ...more,
})
const failing = (error: object) => async () => {
  throw Object.assign(new Error('it broke'), error)
}

describe('checkSandbox', () => {
  it('finds nothing wrong on a computer that has it all', async () => {
    expect(await checkSandbox(undefined, mac())).toEqual([])
    expect(await checkSandbox(['with-node'], mac({ run: async () => table('with-node') }))).toEqual([])
  })

  it('says that another computer will not do', async () => {
    expect(await checkSandbox(undefined, mac({ platform: 'linux', arch: 'x64' }))).toEqual([{ problem: expect.stringContaining('Mac with Apple Silicon') }])
  })

  it('names each missing part with the command that fixes it, and never the token', async () => {
    const nothing = await checkSandbox(undefined, mac({ env: {}, run: failing({ code: 'ENOENT' }) }))
    expect(nothing.map(({ fix }) => fix)).toEqual(['brew install superhq-ai/tap/shuru', 'claude setup-token'])
    const [noSystem] = await checkSandbox(undefined, mac({ run: async () => table() }))
    expect(noSystem?.fix).toMatch(/create claude-code .* && shuru checkpoint create kiln-agent --from claude-code/)
    const [halfDone] = await checkSandbox(undefined, mac({ run: async () => table('claude-code') }))
    expect(halfDone?.fix).toMatch(/^shuru checkpoint create kiln-agent --from claude-code/)
    expect(await checkSandbox(['mine'], mac())).toMatchObject([{ problem: expect.stringContaining('"mine"') }])
    const broken = await checkSandbox(undefined, mac({ run: failing({ code: 1 }) }))
    expect(broken).toEqual([{ problem: "shuru doesn't work: it broke" }])
    expect(JSON.stringify([nothing, broken])).not.toContain('secret-token')
  })
})

it('puts the agent in a virtual machine that reaches only Claude and the websites you allow', () => {
  const stage: WorkStage = { kind: 'work', name: 'build', worker: 'w', prompt: '', artifacts: [], checks: [], skills: [], maxQuestions: 3, gates: [], to: [{ to: 'end', otherwise: false }] }
  const agent = (sandbox?: object) => (visitWorkflow({ stage, prompt: 'x', sandbox, mayAsk: true }) as { steps: { agent: object }[] }).steps[0]?.agent
  expect(agent({})).toMatchObject({ sandbox: 'microvm', image: 'kiln-agent', allowedDomains: ['api.anthropic.com'] })
  expect(agent({ allow: ['registry.npmjs.org'], checkpoint: 'with-node' })).toMatchObject({
    image: 'with-node', allowedDomains: ['api.anthropic.com', 'registry.npmjs.org'],
  })
  expect(agent()).not.toHaveProperty('sandbox')

  const [command] = (visitWorkflow({ stage, prompt: 'x', sandbox: { allow: ['registry.npmjs.org'] }, mayAsk: true, setup: ['npm ci'] }) as { steps: { command: object }[] }).steps
  // Without the token, a command has no use for Claude.
  expect(command?.command).toMatchObject({ sandbox: 'microvm', image: 'kiln-agent', allowedDomains: ['registry.npmjs.org'] })
})

it('shows other folders read-only in the sandbox, and never without one', () => {
  const stage = { kind: 'work', name: 'build', worker: 'w', prompt: '', artifacts: [], checks: [], skills: [], maxQuestions: 3, gates: [], to: [] } as never
  const agent = (more: object) => (visitWorkflow({ stage, prompt: 'x', mayAsk: true, ...more }) as { steps: { agent: object }[] }).steps[0]?.agent
  expect(agent({ sandbox: {}, readDirs: ['/other'] })).toMatchObject({ sandbox: 'microvm', readDirs: ['/other'] })
  expect(agent({ readDirs: ['/other'] })).not.toHaveProperty('readDirs')
  expect(agent({ sandbox: {} })).not.toHaveProperty('readDirs')
})
