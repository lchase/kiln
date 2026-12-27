import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cancelRun, followRun, RunLaunchError, runDirFor, startRun, type AdapterId, type JournalEnvelope, type RunRef } from '@lchase/yak'
import { withoutTokens } from '../github.js'
import { isAlive, stopProcessTree, waitForExit } from './process-tree.js'

interface Launch {
  /** Where to write the workflow for yak. */
  file: string
  /** Made only when the run doesn't exist yet. */
  workflow: () => object
  adapter: AdapterId
  input: Record<string, string>
  /** Starts yak. Only tests set it. */
  command?: [string, ...string[]]
  /** Told about everything that happens, at once. After a restart, also about what happened before it. */
  onEvent?: (event: JournalEnvelope) => void
}

/**
 * Runs a yak workflow, waits for the end, and gives everything that happened. When the run already exists, because Kiln
 * restarted, it only waits for it. An abort stops the run and everything it started, and so does the end of a run that
 * was cut off.
 */
export async function followYak(ref: RunRef, launch: Launch, signal: AbortSignal): Promise<JournalEnvelope[] | 'cancelled'> {
  const { pid, exited, wasAlive } = hasJournal(ref) ? await adopt(ref, signal) : await start(ref, launch, signal)

  let stopping: Promise<void> | undefined
  const stop = () => (stopping ??= wasAlive ? stopProcessTree(pid, () => cancelRun(ref)) : Promise.resolve())
  signal.addEventListener('abort', stop)
  if (signal.aborted) void stop()

  const events: JournalEnvelope[] = []
  try {
    for await (const { event } of followRun(ref, { until: exited })) {
      events.push(event)
      launch.onEvent?.(event)
    }
  } finally {
    signal.removeEventListener('abort', stop)
    await stopping
  }
  if (stopping) return 'cancelled'
  // yak was killed, but what it started can still be at work.
  if (wasAlive && events.at(-1)?.t !== 'run.finished') await stopProcessTree(pid, async () => {}, 0)
  return events
}

interface Followed {
  pid: number
  exited: Promise<unknown>
  /** False for an old run that was gone already. Another program can have its pid now, so it must not be stopped. */
  wasAlive: boolean
}

async function start(ref: RunRef, { file, workflow, adapter, input, command }: Launch, signal: AbortSignal): Promise<Followed> {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(workflow()))
  try {
    const run = await startRun({ ...ref, workflow: file, adapter, input, command, env: withoutTokens(process.env) })
    return { ...run, wasAlive: true }
  } catch (err) {
    // Kiln stopped just after it started this run and came back before the run showed itself.
    if (err instanceof RunLaunchError && hasJournal(ref)) return adopt(ref, signal)
    throw err
  }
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
