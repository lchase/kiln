#!/usr/bin/env node
import { Command } from 'commander'
import type { AdapterId, RunIsolation } from '../ir/types.js'
import { artifactsCommand } from './commands/artifacts.js'
import { cancelCommand } from './commands/cancel.js'
import { graphCommand } from './commands/graph.js'
import { inspectCommand } from './commands/inspect.js'
import { pendingCommand } from './commands/pending.js'
import { resumeCommand } from './commands/resume.js'
import { runCommand } from './commands/run.js'
import { statusCommand } from './commands/status.js'
import { validateCommand } from './commands/validate.js'
import { watchCommand } from './commands/watch.js'
import { parseInputPairs } from './parse-input.js'
import { readVersion } from './version.js'

function requireAdapterId(value: string): AdapterId {
  if (value !== 'mock' && value !== 'claude-code') {
    throw new Error(`--adapter must be "mock" or "claude-code", got "${value}"`)
  }
  return value
}

function requireIsolation(value: string): RunIsolation {
  if (value !== 'worktree' && value !== 'none') {
    throw new Error(`--isolation must be "worktree" or "none", got "${value}"`)
  }
  return value
}

const program = new Command()

program
  .name('yak')
  .description('An agentic workflow engine')
  .version(readVersion())

program
  .command('run')
  .description('Run a workflow YAML file')
  .argument('<workflow>', 'path to the workflow YAML file')
  .option('--adapter <adapter>', 'agent adapter to use', 'claude-code')
  .option('--interactive', 'prompt inline for gate answers instead of exiting to resume later', false)
  .option('--isolation <mode>', 'run inside a fresh git worktree ("worktree") or the plain cwd ("none")', 'none')
  .option(
    '--from <ref>',
    'fork the isolation worktree from this ref instead of HEAD (requires --isolation worktree)',
  )
  .option(
    '--input <pair...>',
    'workflow input as key=value, repeatable — validated against the workflow inputSchema',
  )
  .option('--tag <string>', 'opaque correlation tag, stored on the run and echoed by yak pending/status')
  .option('--run-id <id>', 'use this run id instead of generating one; fails if that run already exists')
  .option('--runs-dir <dir>', 'keep the run in this directory instead of .runs, with .yak beside it')
  .action(
    async (
      workflow: string,
      options: {
        adapter: string
        interactive: boolean
        isolation: string
        from?: string
        input?: string[]
        tag?: string
        runId?: string
        runsDir?: string
      },
    ) => {
      process.exitCode = await runCommand(workflow, {
        adapter: requireAdapterId(options.adapter),
        interactive: options.interactive,
        isolation: requireIsolation(options.isolation),
        from: options.from,
        input: parseInputPairs(options.input),
        tag: options.tag,
        runId: options.runId,
        runsDir: options.runsDir,
      })
    },
  )

program
  .command('resume')
  .description('Resume an interrupted run')
  .argument('<run-id>', 'id of the run to resume')
  .option('--adapter <adapter>', 'must match the adapter the run started with, if given')
  .option('--runs-dir <dir>', 'the directory given to yak run, if any')
  .action(async (runId: string, options: { adapter?: string; runsDir?: string }) => {
    const adapter = options.adapter ? requireAdapterId(options.adapter) : undefined
    process.exitCode = await resumeCommand(runId, adapter, options.runsDir)
  })

program
  .command('cancel')
  .description("Terminate a live run and journal a clean 'cancelled' terminal state")
  .argument('<run-id>', 'id of the run to cancel')
  .action(async (runId: string) => {
    process.exitCode = await cancelCommand(runId)
  })

program
  .command('status')
  .description("Report a run's per-step status")
  .argument('[run-id]', 'id of the run to report on (default: most recent)')
  .action(async (runId: string | undefined) => {
    process.exitCode = await statusCommand(runId)
  })

program
  .command('pending')
  .description('List every run across the repo awaiting a human answer')
  .action(async () => {
    process.exitCode = await pendingCommand()
  })

program
  .command('graph')
  .description("Emit a workflow's DAG as Mermaid to stdout")
  .argument('<workflow>', 'path to the workflow YAML file')
  .action(async (workflow: string) => {
    process.exitCode = await graphCommand(workflow)
  })

program
  .command('validate')
  .description('Check a workflow YAML file with the same checks run uses, without running it')
  .argument('<workflow>', 'path to the workflow YAML file')
  .option('--isolation <mode>', 'check as if run with this --isolation ("worktree" or "none")', 'none')
  .action(async (workflow: string, options: { isolation: string }) => {
    process.exitCode = await validateCommand(workflow, { isolation: requireIsolation(options.isolation) })
  })

program
  .command('inspect')
  .description('Print the normalized workflow and the known agent tools as JSON to stdout')
  .argument('<workflow>', 'path to the workflow YAML file')
  .action(async (workflow: string) => {
    process.exitCode = await inspectCommand(workflow)
  })

program
  .command('watch')
  .description("Live-tail a run's step statuses in a terminal UI")
  .argument('[run-id]', 'id of the run to watch (default: most recent)')
  .action(async (runId: string | undefined) => {
    process.exitCode = await watchCommand(runId)
  })

program
  .command('artifacts')
  .description("List a map step's per-item artifact files for a run")
  .argument('[run-id]', 'id of the run to report on (default: most recent)')
  .action(async (runId: string | undefined) => {
    process.exitCode = await artifactsCommand(runId)
  })

try {
  await program.parseAsync()
} catch (err) {
  console.error((err as Error).message)
  process.exitCode = 1
}
