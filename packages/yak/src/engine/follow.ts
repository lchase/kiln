import { watch, type FSWatcher } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import path from 'node:path'
import type { JournalEnvelope } from '../ir/types.js'
import { journalPath } from './journal.js'

const NEWLINE = 0x0a
const READ_CHUNK_BYTES = 64 * 1024

export interface FollowedEvent {
  event: JournalEnvelope
  /** Byte offset just past this event's line. Save it once the event is
   * handled, and pass it back as `after` to continue from the next one. */
  position: number
}

export interface FollowOptions {
  /** Position of the last event already handled. Default 0: every event. */
  after?: number
  /** Stop following. The iteration ends without an error. */
  signal?: AbortSignal
  /** When this settles, deliver what is left in the journal and end. Pass a
   * run process's `exited` so a process that dies without writing
   * `run.finished` does not leave the follower waiting. */
  until?: Promise<unknown>
}

/** Reads the complete lines after `position`. Bytes past the last newline
 * are a line still being written, so they are left for the next read. */
async function* readCompleteLines(file: string, position: number): AsyncGenerator<{ line: string; position: number }> {
  const handle = await open(file, 'r').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return undefined
    throw err
  })
  if (!handle) return

  try {
    const { size } = await handle.stat()
    if (size < position) {
      throw new Error(`${file} is ${size} bytes, shorter than the position to continue from (${position})`)
    }

    const chunk = Buffer.alloc(READ_CHUNK_BYTES)
    let partial: Buffer[] = []
    let readAt = position
    let lineEnd = position
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, readAt)
      if (bytesRead === 0) return
      readAt += bytesRead

      let from = 0
      for (let at = chunk.indexOf(NEWLINE); at !== -1 && at < bytesRead; at = chunk.indexOf(NEWLINE, from)) {
        const line = Buffer.concat([...partial, chunk.subarray(from, at)])
        partial = []
        from = at + 1
        lineEnd += line.length + 1
        yield { line: line.toString('utf8'), position: lineEnd }
      }
      if (from < bytesRead) partial.push(Buffer.from(chunk.subarray(from, bytesRead)))
    }
  } finally {
    await handle.close()
  }
}

/** Wakes on file system changes in a run directory. Before the directory
 * exists it watches the parent for it to appear. A change that arrives
 * while nobody is waiting is remembered, so none is lost between a read
 * and the next wait. */
class RunDirWatcher {
  private watcher: FSWatcher | undefined
  private watchingRunDir = false
  private changed = false
  private error: Error | undefined
  private wake: (() => void) | undefined

  constructor(private readonly runDir: string) {}

  async arm(): Promise<void> {
    if (this.watchingRunDir) return
    if (await this.isRunDirPresent()) {
      this.watch(this.runDir)
      this.watchingRunDir = true
      return
    }
    if (this.watcher) return
    this.watch(path.dirname(this.runDir))
    // It may have appeared between the check and the watch.
    if (await this.isRunDirPresent()) await this.arm()
  }

  notify(): void {
    this.changed = true
    this.wake?.()
  }

  async wait(): Promise<void> {
    if (!this.changed) await new Promise<void>((resolve) => (this.wake = resolve))
    this.wake = undefined
    this.changed = false
    if (this.error) throw this.error
  }

  close(): void {
    this.watcher?.close()
  }

  private async isRunDirPresent(): Promise<boolean> {
    return stat(this.runDir).then(
      () => true,
      () => false,
    )
  }

  private watch(dir: string): void {
    this.watcher?.close()
    this.watcher = watch(dir, () => this.notify())
    this.watcher.on('error', (err) => {
      this.error = err
      this.notify()
    })
  }
}

/**
 * Every journal event after `after`, then new ones as they are written.
 * Woken by file system notifications, and reads only the bytes added since
 * the last read.
 *
 * Ends once it has caught up and the last event it delivered is
 * `run.finished`. That includes a run suspended at a gate: its process has
 * exited, and the next `yak resume` appends more, so follow again from the
 * last position. A `run.finished` with later events after it is history and
 * does not end the iteration.
 */
export async function* followJournal(runDir: string, opts: FollowOptions = {}): AsyncGenerator<FollowedEvent> {
  const { signal } = opts
  const watcher = new RunDirWatcher(runDir)
  const stop = () => watcher.notify()
  let position = opts.after ?? 0
  let last: JournalEnvelope | undefined
  let draining = false

  signal?.addEventListener('abort', stop)
  const onSettled = () => {
    draining = true
    watcher.notify()
  }
  opts.until?.then(onSettled, onSettled)

  try {
    for (;;) {
      if (signal?.aborted) return
      // Order matters. Watch before reading, so a write during the read
      // wakes the next wait. Note `draining` before reading, so the final
      // read starts after the process has exited.
      await watcher.arm()
      const finalRead = draining

      for await (const { line, position: next } of readCompleteLines(journalPath(runDir), position)) {
        position = next
        if (line.trim() === '') continue
        last = JSON.parse(line) as JournalEnvelope
        yield { event: last, position }
        if (signal?.aborted) return
      }

      if (finalRead || last?.t === 'run.finished') return
      await watcher.wait()
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    watcher.close()
  }
}
