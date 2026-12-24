import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { SetupProblem } from '../task.js'

export interface SandboxConfig {
  /** Websites that agents may reach, by exact host name. Claude's own is always one of them. */
  allow?: string[]
  /** The shuru checkpoint that agents start from. Default: `kiln-agent`, which has git but no programming languages. */
  checkpoint?: string
}

export const DEFAULT_CHECKPOINT = 'kiln-agent'
const CLAUDE = 'api.anthropic.com'
const BASE_CHECKPOINT = 'claude-code'
/** yak hands one of these to the virtual machine, where the agent only sees a stand-in for it. */
const CREDENTIALS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']

/** What a yak step needs to run in its own small virtual machine. */
export function sandboxStep({ allow = [], checkpoint = DEFAULT_CHECKPOINT }: SandboxConfig): object {
  return { sandbox: 'microvm', image: checkpoint, allowedDomains: [...new Set([CLAUDE, ...allow])] }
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
export async function checkSandbox({ checkpoint = DEFAULT_CHECKPOINT }: SandboxConfig = {}, computer: Computer = thisComputer): Promise<SetupProblem[]> {
  const { platform, arch, env, run } = computer
  if (platform !== 'darwin' || arch !== 'arm64') {
    // Nothing else is worth checking here.
    return [{ problem: `The sandbox needs a Mac with Apple Silicon, and this computer is ${platform} on ${arch}.` }]
  }

  const problems: SetupProblem[] = []
  try {
    const names = checkpointNames(await run('shuru', ['checkpoint', 'list']))
    if (!names.includes(checkpoint)) problems.push(missingCheckpoint(checkpoint, names))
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
    return { problem: `The shuru checkpoint "${checkpoint}" from config.json doesn't exist.`, fix: 'shuru checkpoint list' }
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
