import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateCommand } from '../../src/cli/commands/validate.js'
import { executeWorkflowFile } from '../../src/engine/run.js'
import { loadWorkflowYaml } from '../../src/ir/load.js'
import { normalizeWorkflow } from '../../src/ir/normalize.js'
import type { RunIsolation } from '../../src/ir/types.js'
import { validateWorkflow } from '../../src/ir/validate.js'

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

const SKILLS_WITHOUT_SKILL = `name: bad-skills
version: "1"
steps:
  - id: triage
    agent:
      prompt: { inline: "Triage." }
      tools: [Read]
      skills: [widget]
    produces: triage
`

const MISSING_PROMPT = `name: bad-prompt
version: "1"
steps:
  - id: plan
    agent:
      prompt: { file: "does-not-exist/yak-validate-missing-prompt.md" }
    produces: plan
`

const MAP_WRITER = `name: map-writer
version: "1"
steps:
  - id: items
    transform: { fn: threeItems }
    produces: items

  - id: review
    needs: [items]
    map:
      over: items
      step:
        id: review-one
        agent:
          prompt: { inline: "Fix the item." }
          tools: [Edit]
    produces: findings
`

async function expectedMessage(file: string, isolation: RunIsolation = 'none'): Promise<string> {
  try {
    await validateWorkflow(normalizeWorkflow(await loadWorkflowYaml(file)), process.cwd(), isolation)
  } catch (err) {
    return (err as Error).message
  }
  throw new Error(`expected ${file} to fail validation`)
}

async function listRuns(): Promise<string[]> {
  return readdir(path.join(process.cwd(), '.runs')).catch(() => [])
}

describe('yak validate (CLI)', () => {
  let dir: string
  let logs: unknown[]
  let errors: unknown[]
  let logSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'yak-validate-cli-'))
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

  async function fixture(name: string, yaml: string): Promise<string> {
    const file = path.join(dir, name)
    await writeFile(file, yaml, 'utf8')
    return file
  }

  it('returns 0 and prints nothing for a valid workflow', async () => {
    const exitCode = await validateCommand(CI_WORKFLOW)

    expect(exitCode).toBe(0)
    expect(logs).toEqual([])
    expect(errors).toEqual([])
  })

  it.each([
    ['an unknown tool', 'unknown-tool.yaml', UNKNOWN_TOOL],
    ['skills without Skill in tools', 'skills.yaml', SKILLS_WITHOUT_SKILL],
    ['a missing prompt file', 'missing-prompt.yaml', MISSING_PROMPT],
  ])('fails on %s with yak\'s own message on stderr, unchanged', async (_label, name, yaml) => {
    const file = await fixture(name, yaml)
    const expected = await expectedMessage(file)
    const runsBefore = await listRuns()

    const exitCode = await validateCommand(file)

    expect(exitCode).not.toBe(0)
    expect(errors).toEqual([expected])
    expect(logs).toEqual([])
    expect(await listRuns()).toEqual(runsBefore)
    expect(await readdir(dir)).toEqual([name])
  })

  it('names the step in the message when yak does', async () => {
    const file = await fixture('unknown-tool.yaml', UNKNOWN_TOOL)

    await validateCommand(file)

    expect(String(errors[0])).toMatch(/^step "triage": unknown or unsupported tool "Teleport"/)
  })

  it('reports a YAML parse error on stderr', async () => {
    const file = await fixture('broken.yaml', 'steps: [unclosed\n')

    const exitCode = await validateCommand(file)

    expect(exitCode).toBe(1)
    expect(errors).toHaveLength(1)
    expect(logs).toEqual([])
  })

  it('reports a missing workflow file on stderr', async () => {
    const exitCode = await validateCommand(path.join(dir, 'nope.yaml'))

    expect(exitCode).toBe(1)
    expect(String(errors[0])).toContain('ENOENT')
  })

  it('--isolation worktree gives the same error run --isolation worktree gives', async () => {
    const file = await fixture('map-writer.yaml', MAP_WRITER)
    const runsDir = path.join(dir, '.runs')
    const runError = await executeWorkflowFile(file, { isolation: 'worktree', runsDir, cwd: process.cwd() }).then(
      () => undefined,
      (err: Error) => err.message,
    )
    expect(runError).toMatch(/^step "review": isolation: 'none' with concurrency 4 .*"Edit"/)

    const exitCode = await validateCommand(file, { isolation: 'worktree' })

    expect(exitCode).toBe(1)
    expect(errors).toEqual([runError])
    expect(errors).toEqual([await expectedMessage(file, 'worktree')])
  })

  it('does not import the engine run path or an adapter', async () => {
    const source = await readFile(path.join(process.cwd(), 'src', 'cli', 'commands', 'validate.ts'), 'utf8')
    expect(source).not.toMatch(/from '\.\.\/\.\.\/(engine|adapters?)\//)
  })
})
