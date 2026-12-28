import { spawn } from 'node:child_process'
import type { SpawnedProcess, SpawnOptions as SdkSpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { createAgentSandboxNetwork } from '../adapters/sandbox-network.js'
import type { AgentLaunch, AgentSandbox, SandboxProvider } from './provider.js'

/** Ticket 07/08 (roadmap map): `docker/agent-sandbox/`'s default image
 * pins the resolved-per-arch CLI binary to this fixed path at build time
 * (see that Dockerfile's comment) — the SDK's own `options.command` is a
 * *host* path (wrong platform, meaningless inside a container), so it's
 * never forwarded; only `options.args` (the portable CLI flags encoding
 * the rest of `Options`) crosses the container boundary. */
const AGENT_SANDBOX_IMAGE_DEFAULT = 'yak-agent-sandbox:latest'
const CONTAINER_CLI_PATH = '/app/claude-cli'
const CONTAINER_WORKDIR = '/workspace'

/** Builds the `docker run` argv for a sandboxed agent step's CLI child
 * process. Pure/exported for testing, same pattern as
 * `command.ts`'s `dockerRunArgs`. Credentials cross via explicit env-var
 * passthrough (ticket 07) — never a mounted `~/.claude`, which would hand
 * the container broader host state than this one run's auth needs.
 *
 * `skillMounts` are absolute host directories mounted read-only at the
 * same path. They are the configured skill trees and the private wrapper
 * that points Claude Code at them. An empty list adds no mounts. */
export function dockerAgentRunArgs(
  image: string | undefined,
  cwd: string,
  networkName: string,
  proxyUrl: string,
  args: string[],
  hostEnv: NodeJS.ProcessEnv = process.env,
  skillMounts: readonly string[] = [],
): string[] {
  const credentialEnv = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']
    .filter((key) => hostEnv[key] !== undefined)
    .flatMap((key) => ['-e', `${key}=${hostEnv[key]}`])
  const skillVolumes = skillMountArgs(skillMounts)

  return [
    'run',
    '--rm',
    '-i',
    '--network',
    networkName,
    '-v',
    `${cwd}:${CONTAINER_WORKDIR}`,
    ...skillVolumes,
    '-w',
    CONTAINER_WORKDIR,
    '-e',
    `HTTPS_PROXY=${proxyUrl}`,
    '-e',
    `HTTP_PROXY=${proxyUrl}`,
    ...credentialEnv,
    image ?? AGENT_SANDBOX_IMAGE_DEFAULT,
    CONTAINER_CLI_PATH,
    ...args,
  ]
}

function skillMountArgs(skillMounts: readonly string[]): string[] {
  const args: string[] = []
  for (const hostPath of skillMounts) {
    if (!hostPath.startsWith('/') || hostPath.includes(':') || hostPath.includes('\0')) {
      throw new Error(
        `Read-only mount ${JSON.stringify(hostPath)} must be an absolute path without ':' so it can be mounted read-only.`,
      )
    }
    args.push('-v', `${hostPath}:${hostPath}:ro`)
  }
  return args
}

/** The container sandbox: one internal network and an allowlisting proxy sidecar per
 * step, and the Claude CLI run through `docker run` (or Podman's alias). */
export const dockerProvider: SandboxProvider = {
  id: 'docker',
  async prepareAgent(launch: AgentLaunch): Promise<AgentSandbox> {
    const network =
      launch.allowedDomains !== undefined
        ? await createAgentSandboxNetwork(launch.stepId, launch.allowedDomains)
        : await createAgentSandboxNetwork(launch.stepId)
    return {
      // `spawnOptions.command` (a host path) is deliberately dropped, see
      // `dockerAgentRunArgs`: only `.args` (portable CLI flags) cross over.
      spawn: (spawnOptions: SdkSpawnOptions): SpawnedProcess =>
        spawn(
          'docker',
          dockerAgentRunArgs(
            launch.image,
            launch.cwd,
            network.networkName,
            network.proxyUrl,
            spawnOptions.args,
            process.env,
            [...launch.skillMounts, ...(launch.readMounts ?? [])],
          ),
          { signal: spawnOptions.signal },
        ),
      teardown: () => network.teardown(),
    }
  },
}
