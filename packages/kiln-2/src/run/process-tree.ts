import { execFile } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

interface ProcessRow {
  pid: number
  parent: number
  group: number
  command: string
}

/** Running processes. One that has ended but was not cleaned up by its
 * parent still has a pid, and is left out. */
async function listProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await promisify(execFile)('ps', ['-A', '-ww', '-o', 'pid=,ppid=,pgid=,stat=,args='], { maxBuffer: 1 << 26 })
  return stdout.split('\n').flatMap((line) => {
    const [, pid, parent, group, stat, command = ''] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line) ?? []
    return stat && !stat.startsWith('Z') ? [{ pid: Number(pid), parent: Number(parent), group: Number(group), command }] : []
  })
}

/** Whether the process is there and `argument` is in its command. After a
 * restart of the machine, another program can have the pid of an old run. */
export async function isAlive(pid: number, argument = ''): Promise<boolean> {
  return (await listProcesses()).some((row) => row.pid === pid && row.command.includes(argument))
}

/** Asks a process to end that may have ended by itself since it was listed. */
function askToEnd(pid: number): void {
  try {
    process.kill(pid, 'SIGTERM')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
  }
}

/** Politely stops every process with `text` in its command, and what each started. */
export async function stopProcessesWith(text: string): Promise<void> {
  const found = (await listProcesses()).filter(({ command }) => command.includes(text))
  await Promise.all(found.map(({ pid }) => stopProcessTree(pid, async () => askToEnd(pid))))
}

/** Resolves once the process is gone. For one that this process did not start. */
export async function waitForExit(pid: number, argument: string, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && (await isAlive(pid, argument))) await sleep(1000, undefined, { signal }).catch(() => {})
}

/** Adds everything the known processes started, directly or not, including what moved to its own group. */
function grow(known: Set<number>, rows: ProcessRow[]): void {
  for (let before = -1; before !== known.size; ) {
    before = known.size
    for (const { pid, parent, group } of rows) if (known.has(parent) || known.has(group)) known.add(pid)
  }
}

/**
 * Stops a process and everything it started. `stop` asks it to end, and what
 * is still there after `graceMs` is killed. The family is noted before that,
 * because a child whose parent has ended can no longer be traced to it.
 */
export async function stopProcessTree(pid: number, stop: () => Promise<unknown>, graceMs = 3000): Promise<void> {
  const known = new Set([pid])
  grow(known, await listProcesses())
  await stop()

  const deadline = Date.now() + graceMs
  for (;;) {
    const rows = await listProcesses()
    grow(known, rows)
    const left = rows.filter((row) => known.has(row.pid))
    if (left.length === 0) return
    if (Date.now() >= deadline) {
      for (const row of left) {
        try {
          process.kill(row.pid, 'SIGKILL')
        } catch {
          // It ended by itself in the meantime.
        }
      }
    }
    await sleep(50)
  }
}
