import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspectCommand } from '../../src/cli/commands/inspect.js'
import { loadWorkflowYaml } from '../../src/ir/load.js'
import { normalizeWorkflow } from '../../src/ir/normalize.js'
import { KNOWN_AGENT_TOOLS, validateWorkflow } from '../../src/ir/validate.js'

const CI_WORKFLOW = path.join(process.cwd(), 'test', 'workflows', 'ci.yaml')

const UNKNOWN_TOOL = `name: bad-tool
version: "1"
steps:
  - id: triage
    agent:
      prompt: { inline: "Triage." }
      tools: [Read, Teleport]
    produces: triage
`

describe('yak inspect (CLI)', () => {
  let dir: string
  let logs: unknown[]
  let errors: unknown[]
  let logSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'yak-inspect-cli-'))
    logs = []
    errors = []
    logSpy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logs.push(line)
    })
    errorSpy = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      errors.push(line)
    })
  })

  afterEach(async () => {
    logSpy.mockRestore()
    errorSpy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  })

  it('prints { workflow, knownTools } with workflow equal to what a run writes to workflow.json', async () => {
    const exitCode = await inspectCommand(CI_WORKFLOW)

    expect(exitCode).toBe(0)
    expect(errors).toEqual([])
    expect(logs).toHaveLength(1)
    const output = JSON.parse(String(logs[0]))
    expect(Object.keys(output).sort()).toEqual(['knownTools', 'workflow'])
    const expected = JSON.parse(JSON.stringify(normalizeWorkflow(await loadWorkflowYaml(CI_WORKFLOW))))
    expect(output.workflow).toEqual(expected)
    expect(output.workflow.steps.map((s: { id: string }) => s.id)).toEqual(['install', 'lint', 'test', 'summarize'])
  })

  it('knownTools equals the set the validator uses', async () => {
    await inspectCommand(CI_WORKFLOW)

    const { knownTools } = JSON.parse(String(logs[0]))
    expect(knownTools).toEqual([...KNOWN_AGENT_TOOLS])
    expect(knownTools).toContain('Skill')
  })

  it('inspects a workflow that fails validation', async () => {
    const file = path.join(dir, 'unknown-tool.yaml')
    await writeFile(file, UNKNOWN_TOOL, 'utf8')
    await expect(validateWorkflow(normalizeWorkflow(await loadWorkflowYaml(file)))).rejects.toThrow(/Teleport/)

    const exitCode = await inspectCommand(file)

    expect(exitCode).toBe(0)
    expect(errors).toEqual([])
    const { workflow } = JSON.parse(String(logs[0]))
    expect(workflow.steps[0].tools).toEqual(['Read', 'Teleport'])
  })

  it('fails on invalid YAML with the parse error on stderr and nothing on stdout', async () => {
    const file = path.join(dir, 'broken.yaml')
    await writeFile(file, 'steps: [unclosed\n', 'utf8')
    const parseError = await loadWorkflowYaml(file).then(
      () => undefined,
      (err: Error) => err.message,
    )
    expect(parseError).toBeDefined()

    const exitCode = await inspectCommand(file)

    expect(exitCode).toBe(1)
    expect(errors).toEqual([parseError])
    expect(logs).toEqual([])
  })

  it('does not import the engine run path or an adapter', async () => {
    const source = await readFile(path.join(process.cwd(), 'src', 'cli', 'commands', 'inspect.ts'), 'utf8')
    expect(source).not.toMatch(/from '\.\.\/\.\.\/(engine|adapters?)\//)
  })
})
