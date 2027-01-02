import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Repository } from '../factory/types.js'
import type { SetupProblem } from '../task.js'

export interface SandboxConfig {
  /** Websites that agents may reach, by exact host name. Claude's own is always one of them. */
  allow?: string[]
  /** The shuru checkpoint that agents start from. Default: `kiln-agent`, which has git but no programming languages. */
  checkpoint?: string
  /** IPv4 address of the DNS server that agents use. Needed when a website resolves only through your VPN's DNS. Default: shuru's own, 8.8.8.8. */
  dnsResolver?: string
  /** The disk of each virtual machine in MB, at least as big as the one that the checkpoint was made with. Default: shuru's own, 4096. */
  diskSizeMb?: number
  /** The memory of each virtual machine in MB. Default: shuru's own, 2048. */
  memoryMb?: number
  /** The CPU cores of each virtual machine. Default: shuru's own, 2. */
  cpus?: number
}

export const DEFAULT_CHECKPOINT = 'kiln-agent'
const CLAUDE = 'api.anthropic.com'
const BASE_CHECKPOINT = 'claude-code'
/** yak hands one of these to the virtual machine, where the agent only sees a stand-in for it. */
const CREDENTIALS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']

/** The settings for one repository: its own checkpoint comes before that of `config.json`, and its websites are added. */
export function sandboxFor(repository: Repository | undefined, { allow = [], checkpoint }: SandboxConfig = {}): SandboxConfig {
  return { allow: [...new Set([...allow, ...(repository?.allow ?? [])])], checkpoint: repository?.checkpoint ?? checkpoint }
}

/** For an agent that must not find what became of its task. */
export const withoutGitHub = ({ allow = [], ...rest }: SandboxConfig): SandboxConfig => ({ ...rest, allow: allow.filter((host) => !/(^|\.)(github|githubusercontent)\.com$/i.test(host)) })

/** Every checkpoint that agents start from. */
export function checkpointsFor(repositories: Repository[], config?: SandboxConfig): string[] {
  const names = repositories.map((repository) => sandboxFor(repository, config).checkpoint ?? DEFAULT_CHECKPOINT)
  return names.length > 0 ? [...new Set(names)] : [config?.checkpoint ?? DEFAULT_CHECKPOINT]
}

/** What an agent's yak step needs to run in its own small virtual machine. */
export function sandboxStep({ allow = [], checkpoint = DEFAULT_CHECKPOINT }: SandboxConfig): object {
  return { sandbox: 'microvm', image: checkpoint, allowedDomains: [...new Set([CLAUDE, ...allow])] }
}

/** The same for a command. It reaches only the websites you allow, and so not Claude. */
export function sandboxCommand({ allow = [], checkpoint = DEFAULT_CHECKPOINT }: SandboxConfig): object {
  return { sandbox: 'microvm', image: checkpoint, allowedDomains: allow }
}

export interface Computer {
  platform: string
  arch: string
  env: NodeJS.ProcessEnv
  /** Runs a program and gives what it printed. Throws when it isn't there or fails. */
  run: (program: string, args: string[]) => Promise<string>
}

const thisComputer: Computer = {
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  run: async (program, args) => (await promisify(execFile)(program, args, { timeout: 15_000 })).stdout,
}

/** Everything that keeps agents from running in the sandbox on this computer, with how to fix it. Empty when all is well. */
export async function checkSandbox(checkpoints: string[] = [DEFAULT_CHECKPOINT], computer: Computer = thisComputer): Promise<SetupProblem[]> {
  const { platform, arch, env, run } = computer
  if (platform !== 'darwin' || arch !== 'arm64') {
    // Nothing else is worth checking here.
    return [{ problem: `The sandbox needs a Mac with Apple Silicon, and this computer is ${platform} on ${arch}.` }]
  }

  const problems: SetupProblem[] = []
  try {
    const names = checkpointNames(await run('shuru', ['checkpoint', 'list']))
    problems.push(...checkpoints.filter((name) => !names.includes(name)).map((name) => missingCheckpoint(name, names)))
  } catch (err) {
    const isMissing = (err as NodeJS.ErrnoException).code === 'ENOENT'
    problems.push(
      isMissing
        ? { problem: "shuru isn't installed. It runs the small virtual machines that agents work in.", fix: 'brew install superhq-ai/tap/shuru' }
        : { problem: `shuru doesn't work: ${(err as Error).message.trim()}` },
    )
  }
  if (!CREDENTIALS.some((name) => env[name]?.trim())) {
    problems.push({
      problem:
        "Kiln has no Claude token to give to the sandbox, because your normal sign-in can't be used there. Run this, put the token it prints in CLAUDE_CODE_OAUTH_TOKEN, and restart Kiln.",
      fix: 'claude setup-token',
    })
  }
  return problems
}

function missingCheckpoint(checkpoint: string, names: string[]): SetupProblem {
  if (checkpoint !== DEFAULT_CHECKPOINT) {
    return { problem: `The shuru checkpoint "${checkpoint}" from your settings doesn't exist. "Languages and tools" in Kiln's README says how to make one.`, fix: 'shuru checkpoint list' }
  }
  const base = `shuru checkpoint create ${BASE_CHECKPOINT} --recipe claude-code --yes`
  // Claude Code refuses to work without asking when it runs as root.
  const own = `shuru checkpoint create ${DEFAULT_CHECKPOINT} --from ${BASE_CHECKPOINT} -- sh -c 'useradd -m -u 1000 agent'`
  return {
    problem: 'The system that agents start from is missing. Making it takes about ten minutes, once.',
    fix: names.includes(BASE_CHECKPOINT) ? own : `${base} && ${own}`,
  }
}

/** The first column of the table that shuru prints, without its header. */
const checkpointNames = (table: string) =>
  table
    .split('\n')
    .slice(1)
    .flatMap((line) => line.trim().split(/\s+/)[0] || [])
