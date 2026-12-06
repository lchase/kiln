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
}

/** A prepared sandbox for one agent step. */
export interface AgentSandbox {
  /** Passed to the Agent SDK as `spawnClaudeCodeProcess`. */
  spawn(options: SdkSpawnOptions): SpawnedProcess
  /** Always called when the step ends, success or not. */
  teardown(): Promise<void>
}

/** Where an agent step's CLI runs when it is not on the host. `sandbox: 'none'` has no provider. */
export interface SandboxProvider {
  id: 'docker' | 'microvm'
  prepareAgent(launch: AgentLaunch): Promise<AgentSandbox>
}
