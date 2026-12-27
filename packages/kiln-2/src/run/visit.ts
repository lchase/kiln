import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cancelRun, followRun, RunLaunchError, runDirFor, startRun, type AdapterId, type JournalEnvelope, type RunRef } from '@lchase/yak'
import { Ajv2020 } from 'ajv/dist/2020.js'
import type { WorkStage } from '../factory/types.js'
import { withoutTokens } from '../github.js'
import type { AgentInfo, Usage } from '../store.js'
import { sandboxCommand, sandboxStep, type SandboxConfig } from './sandbox.js'
import { isAlive, stopProcessTree, waitForExit } from './process-tree.js'

/** The spec has no list of tools per worker, so every worker gets these. */
const TOOLS = ['Read', 'Grep', 'Glob', 'Bash', 'Write', 'Edit']
/** Lets an agent start a skill by itself. */
const SKILL_TOOL = 'Skill'
/** Lets an agent start others, which many skills do. They run in its sandbox. */
const AGENT_TOOL = 'Task'
/** How many of them one agent may have at work at a time. */
export const MAX_HELPERS = 8
/** Whether the stage uses any skill, also when that is only the one that starts it. */
export const mayStartAgents = (stage: WorkStage): boolean => stage.lead !== undefined || stage.skills.length > 0
const STEP = 'work'
const OUTPUT = 'output'
const SETUP = 'setup'
/** How much of a failed command's output is worth reading. Errors come last. */
const OUTPUT_LINES = 40
/** What a stage without a defined output gives. */
export const TEXT = 'text'

/** What comes before the name of each skill, as in `/kiln:tdd`. It keeps them apart from the repository's own. */
export const SKILLS = 'kiln'

export interface VisitOptions {
  visit: string
  stage: WorkStage
  /** 1 for the task's first time at this stage. */
  round: number
  /** Whether the agent may end with a question instead of its result. */
  mayAsk: boolean
  runId: string
  prompt: string
  model?: string
  /** The saved factory that the task runs on, with its skills. */
  factoryDir: string
  /** Where the agent works. */
  worktree: string
  /** Where the task's runs are kept, outside the worktree so an agent can't commit or delete them. */
  taskDir: string
  adapter: AdapterId
  /** Where Claude Code runs. The mock agent runs nothing, so it needs none. */
  sandbox?: SandboxConfig
  /** The repository's own commands to run first, when this copy of the files hasn't had them yet. */
  setup?: string[]
  /** Runs `setup` on this computer when there is no sandbox. Only tests set it. */
  setupHere?: boolean
  /** Starts yak. Only tests set it. */
  command?: [string, ...string[]]
  signal: AbortSignal
}

/** `isSetUp` says that the commands to run first all worked. */
export type VisitResult = VisitEnd & { isSetUp?: boolean }
type VisitEnd =
  | { status: 'finished'; output: Record<string, unknown>; usage: Usage; agent?: AgentInfo }
  | { status: 'asked'; question: string; options: string[]; usage: Usage; agent?: AgentInfo }
  | { status: 'failed'; reason: string; usage: Usage; agent?: AgentInfo }
  | { status: 'cancelled' }

/**
 * Runs one visit to a stage as its own yak run and waits for the end. When
 * the run already exists, because Kiln restarted, it only waits for it. An
 * abort stops the agent and everything it started, and so does the end of a
 * run that was cut off.
 */
export async function runVisit(opts: VisitOptions): Promise<VisitResult> {
  const ref: RunRef = { cwd: opts.worktree, runId: opts.runId, runsDir: path.join(opts.taskDir, 'runs') }
  const { pid, exited, wasAlive } = hasJournal(ref) ? await adopt(ref, opts.signal) : await start(ref, opts)

  let stopping: Promise<void> | undefined
  const stop = () => (stopping ??= wasAlive ? stopProcessTree(pid, () => cancelRun(ref)) : Promise.resolve())
  opts.signal.addEventListener('abort', stop)
  if (opts.signal.aborted) void stop()

  const events: JournalEnvelope[] = []
  try {
    for await (const { event } of followRun(ref, { until: exited })) events.push(event)
  } finally {
    opts.signal.removeEventListener('abort', stop)
    await stopping
  }
  if (stopping) return { status: 'cancelled' }
  // yak was killed, but its agent can still be at work.
  if (wasAlive && events.at(-1)?.t !== 'run.finished') await stopProcessTree(pid, async () => {}, 0)
  const setup = readSetup(ref)
  if (setup?.failure) return { status: 'failed', usage: { tokens: 0 }, reason: `${opts.stage.name}: ${setup.failure}` }
  const result = { ...readResult(ref, opts.stage, events), isSetUp: setup !== undefined }
  return result.status === 'cancelled' ? result : { ...result, agent: readAgent(path.join(runDirFor(ref), 'sessions', `${STEP}.jsonl`)) }
}

interface Followed {
  pid: number
  exited: Promise<unknown>
  /** False for an old run that was gone already. Another program can have its pid now, so it must not be stopped. */
  wasAlive: boolean
}

async function start(ref: RunRef, opts: VisitOptions): Promise<Followed> {
  const workflow = path.join(opts.taskDir, 'visits', `${opts.runId}.json`)
  mkdirSync(path.dirname(workflow), { recursive: true })
  const skillDir = giveSkills(opts)
  const isMock = opts.adapter === 'mock'
  // The mock agent has no sandbox, and a repository's commands never run outside one.
  const setup = isMock && !opts.setupHere ? undefined : opts.setup
  writeFileSync(workflow, JSON.stringify(visitWorkflow({ ...opts, skillDir, setup, sandbox: isMock ? undefined : (opts.sandbox ?? {}), name: workflowName(opts) })))
  try {
    const run = await startRun({ ...ref, workflow, adapter: opts.adapter, input: { visit: opts.visit }, command: opts.command, env: withoutTokens(process.env) })
    return { ...run, wasAlive: true }
  } catch (err) {
    // Kiln stopped just after it started this run and came back before the run showed itself.
    if (err instanceof RunLaunchError && hasJournal(ref)) return adopt(ref, opts.signal)
    throw err
  }
}

/** Makes a folder with just the skills of this stage, so its agent can't even open another one. */
function giveSkills({ stage, runId, taskDir, factoryDir }: VisitOptions): string | undefined {
  const skills = stage.lead ? [stage.lead, ...stage.skills] : stage.skills
  if (skills.length === 0) return undefined
  const folder = path.join(taskDir, 'skills', runId)
  rmSync(folder, { recursive: true, force: true })
  for (const { name, dir } of skills) {
    const from = path.join(factoryDir, dir)
    for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      const to = path.join(folder, name, path.relative(from, file))
      const content = readFileSync(file)
      mkdirSync(path.dirname(to), { recursive: true })
      // A saved factory has no permissions, and some skills run their own scripts.
      writeFileSync(to, content, { mode: content.subarray(0, 2).toString() === '#!' ? 0o755 : 0o644 })
    }
  }
  return folder
}

const hasJournal = (ref: RunRef) => existsSync(path.join(runDirFor(ref), 'journal.jsonl'))

async function adopt(ref: RunRef, signal: AbortSignal): Promise<Followed> {
  const [first] = readFileSync(path.join(runDirFor(ref), 'journal.jsonl'), 'utf8').split('\n')
  let pid: number | undefined
  try {
    pid = (JSON.parse(first ?? '') as { pid?: number }).pid
  } catch {
    // The computer stopped while yak wrote this.
  }
  if (pid === undefined) throw new Error(`run ${ref.runId} was cut off before it did anything`)
  return { pid, exited: waitForExit(pid, ref.runId, signal), wasAlive: await isAlive(pid, ref.runId) }
}

/** The mock agent finds its answers by this name. From round 2 on they can be in `test-2`, and stay so until `test-3`. */
function workflowName({ adapter, stage, round, worktree }: VisitOptions): string {
  for (let n = adapter === 'mock' ? round : 1; n > 1; n--) {
    if (existsSync(path.join(worktree, 'test', 'fixtures', `${stage.name}-${n}`))) return `${stage.name}-${n}`
  }
  return stage.name
}

/** The yak workflow for a visit: its agent, after the repository's setup when that is still to be done. */
export function visitWorkflow({ stage, prompt, model, sandbox, mayAsk, skillDir, setup = [], name = stage.name }: Pick<VisitOptions, 'stage' | 'prompt' | 'model' | 'sandbox' | 'mayAsk' | 'setup'> & { name?: string; skillDir?: string }): object {
  return {
    name,
    version: '1',
    steps: [
      ...(setup.length > 0
        ? [{ id: SETUP, needs: ['input'], produces: SETUP, command: { run: inOrder(setup), failOn: 'never', ...(sandbox ? sandboxCommand(sandbox) : {}) } }]
        : []),
      {
        id: STEP,
        // yak reuses a result when a step and its inputs are the same. The input holds the visit's name, so a
        // second visit never gets the first one's result.
        needs: setup.length > 0 ? ['input', SETUP] : ['input'],
        ...(setup.length > 0 ? { skipIf: `${SETUP}.exitCode != 0` } : {}),
        produces: OUTPUT,
        agent: {
          prompt: { inline: escapeTemplate(prompt) },
          tools: [...TOOLS, ...(stage.skills.length > 0 ? [SKILL_TOOL] : []), ...(mayStartAgents(stage) ? [AGENT_TOOL] : [])],
          ...(mayStartAgents(stage) ? { maxSubagents: MAX_HELPERS } : {}),
          ...(skillDir !== undefined ? { skillDirs: [skillDir], skillPlugin: SKILLS } : {}),
          ...(sandbox ? sandboxStep(sandbox) : {}),
          ...(model !== undefined ? { model } : {}),
          schema: { inline: answerSchema(stage, mayAsk) },
        },
      },
    ],
  }
}

/** Runs the commands one after the other, up to the first that fails. */
export function inOrder(commands: string[]): string {
  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
  // Each has its own shell, so one can't change what the next one sees, and `&&` or a comment in it stays its own.
  return ['exec 2>&1', ...commands.map((command) => `printf '$ %s\\n' ${quoted(command)}\nsh -c ${quoted(command)} || exit $?`)].join('\n')
}

/** How the repository's commands went. Undefined when there were none, or they were cut off. */
function readSetup(ref: RunRef): { failure?: string } | undefined {
  const file = path.join(runDirFor(ref), 'artifacts', `${SETUP}.json`)
  if (!existsSync(file)) return undefined
  const { exitCode, stdout = '' } = JSON.parse(readFileSync(file, 'utf8')) as { exitCode: number; stdout?: string }
  if (exitCode === 0) return {}
  const lines = stdout.trimEnd().split('\n')
  const end = lines.length > OUTPUT_LINES ? ['…', ...lines.slice(-OUTPUT_LINES)] : lines
  return { failure: `the repository's setup failed with exit code ${exitCode}, so no agent was started.\n\n${end.join('\n')}` }
}

/** yak fills in `{{ name }}` in prompts. Text from a ticket or a file must reach the agent as it is. */
function escapeTemplate(text: string): string {
  return text.replaceAll('{{', '{{"{{"}}')
}

/** yak checks with an older version of JSON Schema and refuses to read the newer one's name. Kiln checks the
 * output again with the right version. */
function withoutDialect({ $schema: _, ...schema }: Record<string, unknown>): Record<string, unknown> {
  return schema
}

const QUESTION = {
  description: 'Only when you stop to ask.',
  type: 'object',
  required: ['text', 'options'],
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1 },
    options: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string', minLength: 1 } },
  },
}

/** What every agent answers with: its result under the result's own name, or a question. */
function answerSchema({ artifacts }: WorkStage, mayAsk: boolean): object {
  const results: Record<string, object> = artifacts.length === 0 ? { [TEXT]: { type: 'string' } } : {}
  for (const { name, schema } of artifacts) {
    const own = withoutDialect(schema)
    // Its references start at its own top, which needs a name now that it is inside another schema.
    results[name] = JSON.stringify(own).includes('"$ref"') ? { $id: `${name}.json`, ...own } : own
  }
  const names = Object.keys(results)
  const base = { type: 'object', additionalProperties: false }
  if (!mayAsk) return { ...base, required: names, properties: results }
  // Claude takes no "one of these" at the top of a schema. So each result needs all the others, and with all of them
  // there is no room left for a question.
  const together = names.length > 1 ? { dependencies: Object.fromEntries(names.map((name) => [name, names.filter((other) => other !== name)])) } : {}
  return { ...base, minProperties: 1, maxProperties: names.length, ...together, properties: { ...results, question: QUESTION } }
}

function readResult(ref: RunRef, stage: WorkStage, events: JournalEnvelope[]): VisitResult {
  const usage: Usage = { tokens: 0 }
  let failure: string | undefined
  for (const event of events) {
    if (event.t === 'budget.consumed') {
      usage.tokens += event.tokens
      if (event.usd !== undefined) usage.usd = (usage.usd ?? 0) + event.usd
    }
    if (event.t === 'step.failed') failure = explainFailure(stage, event.failure.reason, event.failure.detail)
  }

  const last = events.at(-1)
  if (last?.t !== 'run.finished') {
    return { status: 'failed', usage, reason: `${stage.name}: its process ended before it was finished` }
  }
  if (last.reason === 'cancelled') return { status: 'cancelled' }
  if (last.status !== 'ok') {
    return { status: 'failed', usage, reason: failure ?? `${stage.name}: failed without giving a reason` }
  }

  const answer = JSON.parse(readFileSync(path.join(runDirFor(ref), 'artifacts', `${OUTPUT}.json`), 'utf8')) as Record<string, unknown>
  if (answer.question) {
    const { text, options } = answer.question as { text: string; options: string[] }
    return { status: 'asked', usage, question: text, options }
  }
  if (stage.artifacts.length === 0) return { status: 'finished', usage, output: { [TEXT]: answer[TEXT] } }

  const wrong = stage.artifacts.flatMap(({ name, schema }) => {
    // One each, because two schemas can have the same $id.
    const ajv = new Ajv2020({ allErrors: true, strict: false })
    return ajv.validate(schema, answer[name]) ? [] : [ajv.errorsText(ajv.errors, { dataVar: name, separator: '\n' })]
  })
  if (wrong.length > 0) return { status: 'failed', usage, reason: explainFailure(stage, 'schema-invalid', wrong.join('\n')) }
  return { status: 'finished', usage, output: Object.fromEntries(stage.artifacts.map(({ name }) => [name, answer[name]])) }
}

/** Finds what really ran in yak's record of a session, which has one message from Claude Code per line. */
export function readAgent(file: string): AgentInfo | undefined {
  if (!existsSync(file)) return undefined
  const models = new Set<string>()
  let first: string | undefined
  let claudeCode: string | undefined
  let helpers = 0
  const allModels = new Set<string>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    let entry: SessionMessage
    try {
      entry = JSON.parse(line) as SessionMessage
    } catch {
      // The last line of a run that was cut off.
      continue
    }
    if (entry.type === 'system' && entry.subtype === 'init') {
      first ??= entry.model
      claudeCode = entry.claude_code_version ?? claudeCode
    }
    if (entry.type === 'system' && entry.subtype === 'task_started' && entry.task_type === 'local_agent') helpers++
    for (const name of Object.keys(entry.modelUsage ?? {})) allModels.add(name)
    // Claude Code's own helpers can use another model, and it names a made-up one for its own messages.
    const model = entry.type === 'assistant' && !entry.parent_tool_use_id ? entry.message?.model : undefined
    if (model && !model.startsWith('<')) models.add(model)
  }
  if (models.size === 0 && first) models.add(first)
  if (models.size === 0 && !claudeCode) return undefined
  const others = [...allModels].filter((name) => !models.has(name))
  return { models: [...models], claudeCode, ...(helpers > 0 ? { helpers: { count: helpers, models: others } } : {}) }
}

interface SessionMessage {
  type?: string
  subtype?: string
  model?: string
  claude_code_version?: string
  task_type?: string
  modelUsage?: Record<string, unknown>
  parent_tool_use_id?: string | null
  message?: { model?: string }
}

function explainFailure(stage: WorkStage, reason: string, detail: string): string {
  if (reason !== 'schema-invalid') return `${stage.name}: ${detail}`
  // Each line starts with the name of the output it is about.
  const lines = detail.split('\n')
  const files = stage.artifacts.filter(({ name }) => lines.some((line) => line.split(/[.:/ ]/)[0] === name)).map(({ file }) => file)
  return `${stage.name}: its output doesn't match ${files.join(' and ') || 'its definition'}. ${lines.join('. ')}`
}
