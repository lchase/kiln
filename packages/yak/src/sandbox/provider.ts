import type { Readable } from 'node:stream'
import type { SpawnedProcess, SpawnOptions as SdkSpawnOptions } from '@anthropic-ai/claude-agent-sdk'

/** What a provider needs to know to start an agent step's CLI somewhere isolated. */
export interface AgentLaunch {
  stepId: string
  /** The step's worktree on the host. */
  cwd: string
  /** Provider-specific image or checkpoint. Omitted means the provider's default. */
  image?: string
  /** Egress allowlist (hostnames). Omitted means the provider's default (the Anthropic API only). */
  allowedDomains?: string[]
  /** Absolute host directories to expose read-only at the same path. */
  skillMounts: readonly string[]
  /** More of them, which hold no skills. */
  readMounts?: readonly string[]
}

/** A prepared sandbox for one agent step. */
export interface AgentSandbox {
  /** Passed to the Agent SDK as `spawnClaudeCodeProcess`. */
  spawn(options: SdkSpawnOptions): SpawnedProcess
  /** Always called when the step ends, success or not. */
  teardown(): Promise<void>
}

/** What a provider needs to run a `command` step in isolation. */
export interface CommandLaunch {
  /** The step's worktree on the host. */
  cwd: string
  /** The shell command line. */
  run: string
  /** Directory under the worktree to run in. */
  subdir?: string
  /** Provider-specific image or checkpoint. Omitted means the provider's default. */
  image?: string
  /** The only hosts the command may reach. Omitted or empty means no network. */
  allowedDomains?: string[]
  /** Per-item data from a `map` step. */
  env?: Record<string, string>
}

/** The part of a child process that command steps use. `ChildProcess` satisfies it. */
export interface CommandChild {
  stdout: Readable | null
  stderr: Readable | null
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

/** Where an agent step's CLI runs when it is not on the host. `sandbox: 'none'` has no provider. */
export interface SandboxProvider {
  id: 'docker' | 'microvm'
  prepareAgent(launch: AgentLaunch): Promise<AgentSandbox>
  /** Command steps run in the sandbox. Providers that do not support it omit this. */
  runCommand?(launch: CommandLaunch): CommandChild
}
