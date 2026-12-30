import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { runDirFor, type AdapterId, type JournalEnvelope, type RunRef } from '@lchase/yak'
import { Ajv2020 } from 'ajv/dist/2020.js'
import type { WorkStage } from '../factory/types.js'
import type { AgentInfo, PlanPause, Usage } from '../store.js'
import { readLimits, type SessionLimits } from './limits.js'
import { sandboxCommand, sandboxStep, withoutGitHub, type SandboxConfig } from './sandbox.js'
import { followYak } from './yak-run.js'

/** The spec has no list of tools per worker, so every worker gets these. */
const TOOLS = ['Read', 'Grep', 'Glob', 'Bash', 'Write', 'Edit']
const CHANGES_FILES: ReadonlySet<string> = new Set(['Write', 'Edit'])
/** Lets an agent start a skill by itself. */
const SKILL_TOOL = 'Skill'
/** Lets an agent start others, which many skills do. They run in its sandbox. */
const AGENT_TOOL = 'Task'
/** How many of them one agent may have at work at a time. */
export const MAX_HELPERS = 8
/** Whether the stage uses any skill, also when that is only the one that starts it. */
export const mayStartAgents = (stage: WorkStage): boolean => stage.lead !== undefined || stage.skills.length > 0
export const STEP = 'work'
const OUTPUT = 'output'
export const SETUP = 'setup'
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
  /** Keeps the agent itself off GitHub, whatever `sandbox` allows. The setup can still get packages there. */
  hidesGitHub?: boolean
  /** It gets no tools that change files. */
  onlyReads?: boolean
  /** Folders outside of `worktree` that the agent can read and never change. Only in the sandbox. */
  readDirs?: string[]
  /** The repository's own commands to run first, when this copy of the files hasn't had them yet. */
  setup?: string[]
  /** Runs `setup` on this computer when there is no sandbox. Only tests set it. */
  commandsHere?: boolean
  /** Starts yak. Only tests set it. */
  command?: [string, ...string[]]
  signal: AbortSignal
}

/** `isSetUp` says that the commands to run first all worked. */
export type VisitResult = VisitEnd & { isSetUp?: boolean; limits?: SessionLimits }
type VisitEnd =
  | { status: 'finished'; output: Record<string, unknown>; usage: Usage; agent?: AgentInfo }
  | { status: 'asked'; question: string; options: string[]; usage: Usage; agent?: AgentInfo }
  | { status: 'failed'; reason: string; usage: Usage; agent?: AgentInfo }
  /** It ran into a limit of your Claude plan. */
  | { status: 'paused'; pause: PlanPause; usage: Usage; agent?: AgentInfo }
  | { status: 'cancelled' }

/**
 * Runs one visit to a stage as its own yak run and waits for the end. When
 * the run already exists, because Kiln restarted, it only waits for it. An
 * abort stops the agent and everything it started, and so does the end of a
 * run that was cut off.
 */
export async function runVisit(opts: VisitOptions): Promise<VisitResult> {
  const ref: RunRef = { cwd: opts.worktree, runId: opts.runId, runsDir: path.join(opts.taskDir, 'runs') }
  const { adapter, command, signal } = opts
  const events = await followYak(ref, { file: path.join(opts.taskDir, 'visits', `${opts.runId}.json`), workflow: () => workflowFor(opts), adapter, input: { visit: opts.visit }, command }, signal)
  if (events === 'cancelled') return { status: 'cancelled' }
  const setup = readSetup(ref)
  if (setup?.failure) return { status: 'failed', usage: { tokens: 0 }, reason: `${opts.stage.name}: ${setup.failure}` }
  const result = { ...readResult(ref, opts.stage, events), isSetUp: setup !== undefined }
  if (result.status === 'cancelled') return result
  const session = sessionFile(ref)
  const agent = readAgent(session)
  const limits = readLimits(session)
  // For yak, this is a failure like any other.
  if (result.status === 'failed' && limits.hit) return { status: 'paused', pause: limits.hit, usage: result.usage, agent, limits, isSetUp: result.isSetUp }
  return { ...result, agent, limits }
}

/** Where yak writes down what the agent says and does. */
export const sessionFile = (ref: RunRef) => path.join(runDirFor(ref), 'sessions', `${STEP}.jsonl`)

function workflowFor(opts: VisitOptions): object {
  const isMock = opts.adapter === 'mock'
  // The mock agent has no sandbox, and a repository's commands never run outside one.
  const setup = isMock && !opts.commandsHere ? undefined : opts.setup
  return visitWorkflow({ ...opts, skillDir: giveSkills(opts), setup, sandbox: isMock ? undefined : (opts.sandbox ?? {}), name: workflowName(opts) })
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

/** The mock agent finds its answers by this name. From round 2 on they can be in `test-2`, and stay so until `test-3`. */
function workflowName({ adapter, stage, round, worktree }: VisitOptions): string {
  for (let n = adapter === 'mock' ? round : 1; n > 1; n--) {
    if (existsSync(path.join(worktree, 'test', 'fixtures', `${stage.name}-${n}`))) return `${stage.name}-${n}`
  }
  return stage.name
}

/** The yak workflow for a visit: its agent, after the repository's setup when that is still to be done. */
export function visitWorkflow({ stage, prompt, model, sandbox, hidesGitHub, onlyReads = false, mayAsk, skillDir, readDirs = [], setup = [], name = stage.name }: Pick<VisitOptions, 'stage' | 'prompt' | 'model' | 'sandbox' | 'hidesGitHub' | 'onlyReads' | 'mayAsk' | 'setup' | 'readDirs'> & { name?: string; skillDir?: string }): object {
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
          tools: [...TOOLS.filter((tool) => !onlyReads || !CHANGES_FILES.has(tool)), ...(stage.skills.length > 0 ? [SKILL_TOOL] : []), ...(mayStartAgents(stage) ? [AGENT_TOOL] : [])],
          ...(mayStartAgents(stage) ? { maxSubagents: MAX_HELPERS } : {}),
          ...(skillDir !== undefined ? { skillDirs: [skillDir], skillPlugin: SKILLS } : {}),
          ...(sandbox ? { ...sandboxStep(hidesGitHub ? withoutGitHub(sandbox) : sandbox), ...(readDirs.length > 0 ? { readDirs } : {}) } : {}),
          ...(model !== undefined ? { model } : {}),
          schema: { inline: answerSchema(stage, mayAsk) },
        },
      },
    ],
  }
}

/** Keeps the shell from reading anything in the text. */
export const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** How much of a command's output is worth keeping. Errors come last. */
const OUTPUT_LINES = 60
const OUTPUT_LENGTH = 8_000

export function endOf(output: string, maxLines = OUTPUT_LINES, maxLength = OUTPUT_LENGTH): string {
  const lines = output.trimEnd().split('\n')
  const end = lines.slice(-maxLines).join('\n').slice(-maxLength)
  return end.length < lines.join('\n').length ? `…\n${end}` : end
}

/** Runs the commands one after the other, up to the first that fails. */
export function inOrder(commands: string[]): string {
  // Each has its own shell, so one can't change what the next one sees, and `&&` or a comment in it stays its own.
  return ['exec 2>&1', ...commands.map((command) => `printf '$ %s\\n' ${quoted(command)}\nsh -c ${quoted(command)} || exit $?`)].join('\n')
}

/** How the repository's commands went. Undefined when there were none, or they were cut off. */
function readSetup(ref: RunRef): { failure?: string } | undefined {
  const file = path.join(runDirFor(ref), 'artifacts', `${SETUP}.json`)
  if (!existsSync(file)) return undefined
  const { exitCode, stdout = '' } = JSON.parse(readFileSync(file, 'utf8')) as { exitCode: number; stdout?: string }
  if (exitCode === 0) return {}
  return { failure: `the repository's setup failed with exit code ${exitCode}, so no agent was started.\n\n${endOf(stdout)}` }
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
