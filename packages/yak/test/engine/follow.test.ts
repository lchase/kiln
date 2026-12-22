import { appendFile, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { followJournal, type FollowedEvent, type FollowOptions } from '../../src/engine/follow.js'
import { appendJournalEvent, journalPath } from '../../src/engine/journal.js'
import type { JournalEvent } from '../../src/ir/types.js'

const STARTED: JournalEvent = {
  t: 'run.started',
  runId: 'run-1',
  workflow: 'wf',
  inputHash: 'h',
  adapter: 'mock',
  isolation: 'none',
}
const SUSPENDED: JournalEvent = { t: 'run.finished', status: 'suspended' }
const RESUMED: JournalEvent = { t: 'run.resumed', pid: 1 }
const FINISHED: JournalEvent = { t: 'run.finished', status: 'ok' }

const wrote = (name: string): JournalEvent => ({ t: 'artifact.written', name, hash: 'h', bytes: 1 })
const label = ({ event }: FollowedEvent) => (event.t === 'artifact.written' ? event.name : event.t)

describe('followJournal', () => {
  let runDir: string

  beforeEach(async () => {
    runDir = path.join(await mkdtemp(path.join(tmpdir(), 'yak-follow-')), 'run-1')
  })

  const append = async (...events: JournalEvent[]) => {
    for (const event of events) await appendJournalEvent(runDir, 'run-1', event)
  }
  const collect = async (opts?: FollowOptions) => {
    const seen: FollowedEvent[] = []
    for await (const followed of followJournal(runDir, opts)) seen.push(followed)
    return seen
  }

  it('delivers past events in order, then ends at run.finished', async () => {
    await append(STARTED, wrote('a'), FINISHED)
    expect((await collect()).map(label)).toEqual(['run.started', 'a', 'run.finished'])
  })

  it('delivers each new event within a second of it being written', async () => {
    await append(STARTED)
    const follow = followJournal(runDir)
    await follow.next()

    for (const name of ['a', 'b', 'c']) {
      const next = follow.next()
      const writtenAt = Date.now()
      await append(wrote(name))
      const { value } = await next
      expect(label(value as FollowedEvent)).toBe(name)
      expect(Date.now() - writtenAt).toBeLessThan(1000)
    }
    await follow.return(undefined)
  })

  it('waits for a run directory that does not exist yet', async () => {
    const seen = collect()
    await new Promise((r) => setTimeout(r, 50))
    await append(STARTED, FINISHED)
    expect((await seen).map(label)).toEqual(['run.started', 'run.finished'])
  })

  it('continues from any saved position with nothing missed or repeated', async () => {
    await append(STARTED, wrote('é'), wrote('b'), FINISHED)
    const all = await collect()
    for (let i = 0; i < all.length - 1; i++) {
      expect(await collect({ after: all[i]?.position })).toEqual(all.slice(i + 1))
    }
  })

  it('misses and repeats nothing when it restarts over and over during writing', async () => {
    const names = Array.from({ length: 200 }, (_, i) => `n${i}`)
    const writing = append(STARTED, ...names.map(wrote), FINISHED)

    const seen: string[] = []
    let after = 0
    while (seen.at(-1) !== 'run.finished') {
      let taken = 0
      for await (const followed of followJournal(runDir, { after })) {
        seen.push(label(followed))
        after = followed.position
        if (++taken === 7) break
      }
    }
    await writing
    expect(seen).toEqual(['run.started', ...names, 'run.finished'])
  })

  it('waits for the rest of a half-written last line', async () => {
    await append(STARTED)
    const follow = followJournal(runDir)
    await follow.next()

    const line = `${JSON.stringify({ ...wrote('é'), at: 'now', runId: 'run-1' })}\n`
    // Split inside the two bytes of é.
    const bytes = Buffer.from(line)
    const cut = bytes.indexOf(0xc3) + 1

    let settled = false
    const next = follow.next().finally(() => (settled = true))
    await appendFile(journalPath(runDir), bytes.subarray(0, cut))
    await new Promise((r) => setTimeout(r, 200))
    expect(settled).toBe(false)

    await appendFile(journalPath(runDir), bytes.subarray(cut))
    expect(label((await next).value as FollowedEvent)).toBe('é')
    await follow.return(undefined)
  })

  it('reads an event larger than one read chunk', async () => {
    const name = 'x'.repeat(200_000)
    await append(STARTED, wrote(name), FINISHED)
    expect((await collect()).map(label)).toEqual(['run.started', name, 'run.finished'])
  })

  it('does not end at a run.finished that a resume has already followed', async () => {
    await append(STARTED, SUSPENDED, RESUMED, FINISHED)
    expect((await collect()).map(label)).toEqual(['run.started', 'run.finished', 'run.resumed', 'run.finished'])
  })

  it('ends at a suspended run, and continues from there after a resume', async () => {
    await append(STARTED, SUSPENDED)
    const after = (await collect()).at(-1)?.position
    const second = collect({ after })
    await append(RESUMED, FINISHED)
    expect((await second).map(label)).toEqual(['run.resumed', 'run.finished'])
  })

  it('delivers what is left and ends when `until` settles without a run.finished', async () => {
    await append(STARTED)
    let exit = () => {}
    const seen = collect({ until: new Promise<void>((resolve) => (exit = resolve)) })
    await append(wrote('a'))
    exit()
    expect((await seen).map(label)).toEqual(['run.started', 'a'])
  })

  it('ends without an error when aborted while waiting', async () => {
    await append(STARTED)
    const controller = new AbortController()
    const seen = collect({ signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    expect((await seen).map(label)).toEqual(['run.started'])
  })

  it('rejects a position past the end of the journal', async () => {
    await append(STARTED)
    const { size } = await stat(journalPath(runDir))
    await expect(collect({ after: size + 1 })).rejects.toThrow(/shorter than the position/)
  })

  it('rejects a complete line that is not JSON', async () => {
    await mkdir(runDir)
    await writeFile(journalPath(runDir), 'not json\n')
    await expect(collect()).rejects.toThrow(SyntaxError)
  })
})
