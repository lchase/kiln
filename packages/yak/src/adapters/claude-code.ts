import { mkdir, appendFile } from 'node:fs/promises'
import path from 'node:path'
import {
  query,
  type Options,
  type SDKMessage,
  type SDKResultError,
  type SDKResultSuccess,
} from '@anthropic-ai/claude-agent-sdk'
import type { StepFailure } from '../ir/types.js'
import { AgentStepFailedError } from '../steps/agent.js'
import { dockerProvider } from '../sandbox/docker.js'
import type { AgentSandbox, SandboxProvider } from '../sandbox/provider.js'
import { prepareSkillPlugin, prepareSkillSearch } from './skill-dirs.js'
export { dockerAgentRunArgs } from '../sandbox/docker.js'
import type { AgentAdapter, AgentAdapterRequest, AgentAdapterResponse } from './types.js'

/**
 * M2 tickets 01/10: `tools` is the SDK's availability allowlist (not the
 * approval-only `allowedTools` spec.md §5 originally, and incorrectly,
 * named) — it restricts what the model can call independent of
 * `permissionMode`. `bypassPermissions` is the only `permissionMode` that
 * needs no `canUseTool` callback, which yak can't provide (agent steps
 * have no channel to ask a human, spec §3.6). Fixed engine-wide, not a
 * per-step IR field — see ticket 10.
 *
 * Agent steps do not load the operator's user settings (`~/.claude`: its
 * CLAUDE.md, plugins, skills, agents, hooks) or any MCP server. Those added
 * about 120K tokens to every turn of every step, and a sandboxed step never
 * had them anyway. Project and local settings of the checkout still load, and
 * so do configured skill directories (`additionalDirectories`).
 */
const FIXED_OPTIONS: Options = {
  permissionMode: 'bypassPermissions',
  allowDangerouslySkipPermissions: true,
  settingSources: ['project', 'local'],
  strictMcpConfig: true,
}

/** File-mutating tools whose `file_path` input we scan for `filesChanged`. */
const FILE_MUTATING_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])

function collectFilesChanged(message: SDKMessage, into: Set<string>): void {
  if (message.type !== 'assistant') return
  for (const block of message.message.content) {
    if (block.type !== 'tool_use') continue
    if (!FILE_MUTATING_TOOLS.has(block.name)) continue
    const input = block.input
    if (input && typeof input === 'object' && 'file_path' in input) {
      const filePath = (input as { file_path: unknown }).file_path
      if (typeof filePath === 'string') into.add(filePath)
    }
  }
}

/**
 * M2 ticket 04's failure-mode -> StepFailure mapping table. Permission
 * denials are checked ahead of this (they can appear on a success result
 * too); this only classifies the terminal error subtypes.
 */
function mapResultError(result: SDKResultError): StepFailure {
  const detail = result.errors.length > 0 ? result.errors.join('; ') : `${result.subtype} (no detail)`
  switch (result.subtype) {
    case 'error_max_budget_usd':
      return { reason: 'budget-exhausted', detail, recoverable: false }
    case 'error_max_turns':
      // Same prompt/session would hit the same cap again — not schema-repair's job (§3.5 is schema-invalid only).
      return { reason: 'adapter-error', detail, recoverable: false }
    case 'error_max_structured_output_retries':
      return { reason: 'adapter-error', detail, recoverable: false }
    case 'error_during_execution':
    default:
      return { reason: 'adapter-error', detail, recoverable: true }
  }
}

/**
 * Real `AgentAdapter` wrapping the Claude Agent SDK's `query()`. One
 * instance per step invocation — mirrors `MockAdapter`'s per-step
 * construction in `scheduler.ts` — since `sessions/<step>.jsonl` (spec
 * §4.1) needs the run directory and step id that `AgentAdapterRequest`
 * itself doesn't carry.
 */
export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = 'claude-code'

  constructor(
    private readonly runDir: string,
    private readonly stepId: string,
    /** Set (non-`undefined`) when the step is sandboxed; `image` is `undefined` for the
     * provider's default. `allowedDomains`, when set, replaces its default allowlist.
     * `provider` defaults to the container one. See ticket 07/08. */
    private readonly sandbox?: { provider?: SandboxProvider; image?: string; allowedDomains?: string[] },
    /** Host skill directories. Omitted or empty leaves discovery and mounts unchanged. */
    private readonly skillDirs?: readonly string[],
    /** Skill names to link from `skillDirs`. Omitted links all of them. */
    private readonly skills?: readonly string[],
    /** Offers them as a plugin with this name, and no other skills. */
    private readonly skillPlugin?: string,
    /** How many agents this one may have at work at a time. */
    private readonly maxSubagents?: number,
    /** Host directories that the sandbox shows read-only. */
    private readonly readDirs: readonly string[] = [],
  ) {}

  /** What each session had used at the end of its last call. A resumed one goes on counting from there. */
  readonly #counted = new Map<string, { input: number; output: number }>()

  async run(req: AgentAdapterRequest): Promise<AgentAdapterResponse> {
    const abortController = new AbortController()
    if (req.signal.aborted) abortController.abort(req.signal.reason)
    else req.signal.addEventListener('abort', () => abortController.abort(req.signal.reason))

    const plugin =
      this.skillPlugin === undefined ? undefined : prepareSkillPlugin(this.skillPlugin, this.skillDirs, this.skills)
    const skills = plugin ?? prepareSkillSearch(this.skillDirs, this.skills)
    let sandbox: AgentSandbox | undefined
    try {
      if (this.sandbox) {
        sandbox = await (this.sandbox.provider ?? dockerProvider).prepareAgent({
          stepId: this.stepId,
          cwd: req.cwd,
          ...(this.sandbox.image !== undefined ? { image: this.sandbox.image } : {}),
          ...(this.sandbox.allowedDomains !== undefined ? { allowedDomains: this.sandbox.allowedDomains } : {}),
          skillMounts: skills.mountPaths,
          readMounts: this.readDirs,
        })
      }

      const options: Options = {
        ...FIXED_OPTIONS,
        abortController,
        cwd: req.cwd,
        tools: req.tools,
        ...(req.model !== undefined ? { model: req.model } : {}),
        ...(req.systemPrompt !== undefined ? { systemPrompt: req.systemPrompt } : {}),
        // §3.4 `context: { session }` resume vs `'fresh'` (ticket 06): a
        // prior sessionId genuinely replays that session's transcript via
        // `resume`; omitting it is `'fresh'` — no explicit teardown needed,
        // and this Options object is always freshly built per call, never
        // reused/mutated across steps.
        ...(req.sessionId !== undefined ? { resume: req.sessionId } : {}),
        ...(req.schema !== undefined
          ? { outputFormat: { type: 'json_schema', schema: req.schema as Record<string, unknown> } }
          : {}),
        // `settingSources` keeps `project` (in FIXED_OPTIONS) so `--add-dir` skills load.
        ...(skills.additionalDirectories.length > 0
          ? { additionalDirectories: skills.additionalDirectories }
          : {}),
        ...(plugin ? { plugins: plugin.plugins, skills: plugin.names } : {}),
        ...(this.maxSubagents !== undefined ? { settings: { env: subagentEnv(this.maxSubagents) } } : {}),
        // Substitutes the provider's isolated spawn for the SDK's default local one.
        ...(sandbox ? { spawnClaudeCodeProcess: (o) => sandbox!.spawn(o) } : {}),
      }

      try {
        const sessionLogPath = path.join(this.runDir, 'sessions', `${this.stepId}.jsonl`)
        await mkdir(path.dirname(sessionLogPath), { recursive: true })

        const filesChanged = new Set<string>()
        let result: Extract<SDKMessage, { type: 'result' }> | undefined

        // `query()` itself throwing (bad options, the CLI process failing to
        // spawn at all) is a hard infra failure — left to propagate unwrapped,
        // same as a thrown/rejected promise before any message ever arrived.
        // Once the stream is iterating, though, an error thrown mid-stream is
        // a genuine per-turn failure (the SDK wraps some structured-output
        // exhaustion cases this way instead of a `result` message) — same
        // class of thing `mapResultError` below handles, so it needs the same
        // `AgentStepFailedError` wrapping to go through the typed StepFailure
        // path (and, inside a `map`, respect `onItemFailure` instead of
        // hard-failing the whole run).
        const stream = query({ prompt: req.prompt, options })
        try {
          // Ticket 03: write the raw SDKMessage stream verbatim, one JSON
          // object per line, unfiltered — already JSONL-shaped, matches the
          // SDK's own on-disk session format.
          for await (const message of stream) {
            await appendFile(sessionLogPath, `${JSON.stringify(message)}\n`, 'utf8')
            collectFilesChanged(message, filesChanged)
            if (message.type === 'result') result = message
          }
        } catch (err) {
          throw new AgentStepFailedError({
            reason: 'adapter-error',
            detail: `claude-code adapter for step "${this.stepId}": query() stream errored: ${(err as Error).message}`,
            recoverable: true,
          })
        }

        if (!result) {
          // Ticket 04: a thrown/rejected promise around the `for await` loop is
          // one failure mode; a stream that ends with no result message at all
          // (still possible if the process exits without yielding one) is the
          // same class of failure — treated identically.
          throw new AgentStepFailedError({
            reason: 'adapter-error',
            detail: `claude-code adapter for step "${this.stepId}": query() stream ended without a result message`,
            recoverable: true,
          })
        }

        if (result.permission_denials.length > 0) {
          throw new AgentStepFailedError({
            reason: 'tool-denied',
            detail: `tool call(s) denied: ${result.permission_denials.map((d) => d.tool_name).join(', ')}`,
            recoverable: false,
          })
        }

        if (result.subtype !== 'success') {
          throw new AgentStepFailedError(mapResultError(result))
        }

        const usd = reportedUsd(result)
        return {
          output: result.structured_output ?? result.result,
          sessionId: result.session_id,
          tokens: this.#tokensOf(result),
          ...(usd !== undefined ? { usd } : {}),
          filesChanged: [...filesChanged].sort(),
          stopReason: 'complete',
        }
      } finally {
        await sandbox?.teardown()
      }
    } finally {
      skills.cleanup()
    }
  }

  /** `usage` covers the main agent only, so with subagents the totals per model are added up. */
  #tokensOf(result: SDKResultSuccess): { input: number; output: number } {
    if (this.maxSubagents === undefined) return { input: result.usage.input_tokens, output: result.usage.output_tokens }
    const total = { input: 0, output: 0 }
    for (const { inputTokens, outputTokens } of Object.values(result.modelUsage)) {
      total.input += inputTokens
      total.output += outputTokens
    }
    const before = this.#counted.get(result.session_id)
    this.#counted.set(result.session_id, total)
    return before && total.output >= before.output ? { input: total.input - before.input, output: total.output - before.output } : total
  }
}

/**
 * Passed as settings, because no sandbox forwards the environment. Without
 * background tasks the CLI holds the turn until every subagent has reported.
 */
function subagentEnv(max: number): Record<string, string> {
  return {
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(max),
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  }
}

/** Dollars the CLI already reported. Absent or non-finite stays unset. */
function reportedUsd(result: object): number | undefined {
  if (!('total_cost_usd' in result)) return undefined
  const value = result.total_cost_usd
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return value
}
