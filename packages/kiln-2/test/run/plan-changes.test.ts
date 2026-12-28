import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { asksOf, type FolderFile } from '../../src/plan.js'
import { answerLost, changesOf, leaveChanges, lostIn, takeOverChanges } from '../../src/run/plan-changes.js'
import { approvePlan, waitsForAnswer } from '../../src/run/plans.js'
import { addTicketFolder } from '../../src/sources/folder.js'
import { EXAMPLES } from '../factory/helpers.js'
import { REPO, setup } from './setup.js'

const file = (name: string, text: string): FolderFile => ({ name, text })
const A = file('01-a.md', '# A\n\nBlocked by: none')
const B = file('02-b.md', '# B\n\nBlocked by: 01')
const C = file('03-c.md', '# C\n\nBlocked by: 02')
const D = file('04-d.md', '# D\n\nBlocked by: none')

describe('a plan that changes while it runs', () => {
  let k: ReturnType<typeof setup>
  const add = (...files: FolderFile[]) => addTicketFolder(REPO, { name: 'export', files }, k.store)
  const plan = () => k.store.plan(1)!
  const task = (name: string) => k.store.byKey(plan().tickets.find((ticket) => ticket.file === name)!.key)!
  const takeOver = () => takeOverChanges(1, { seen: plan().next!.at, by: 'lawrence' }, k)
  const start = (...files: FolderFile[]) => {
    const { plan } = add(...files)
    approvePlan(1, { seen: plan.updatedAt, by: 'lawrence' }, k)
  }
  /** As if an agent were at work on it. */
  const begin = (name: string) => k.store.record(task(name).id, { state: 'waiting', factoryVersion: 'v', reason: 'Is this plan right?' })
  beforeEach(() => {
    // Nothing starts by itself here.
    k = setup({}, { checkSetup: async () => [{ problem: 'none', fix: '' } as never], adapter: 'claude-code' }, path.join(EXAMPLES, 'simple'))
  })
  afterEach(() => {
    k.runner.close()
    k.store.close()
  })

  it('makes a task of a new ticket only after you agree', () => {
    start(A, B)
    expect(add(A, B, C).result).toBe('changed')
    expect(add(A, B, C).result).toBe('already added')
    expect(k.store.list()).toHaveLength(2)
    expect(asksOf(plan(), { unclear: [], loops: [] })).toBe('The tickets of this plan have changed')
    expect(waitsForAnswer(plan(), k.store)).toEqual([])
    takeOver()
    expect(task('03-c.md')).toMatchObject({ state: 'blocked', reason: 'It waits for 02-b.md' })
    expect(plan().next).toBeUndefined()
    expect(add(A, B, C).result).toBe('already added')
  })

  it('has nothing to ask when only the spec or a note changed', () => {
    start(A, B)
    expect(add(A, B, file('spec.md', '# Export of notes'), file('notes.md', 'x')).result).toBe('already added')
    expect(plan()).toMatchObject({ title: 'Export of notes', leftOut: ['notes.md', 'spec.md'] })
    expect(plan().next).toBeUndefined()
  })

  it('gives a new order and text only to tasks that have not started', () => {
    start(A, B, D)
    begin('01-a.md')
    add(file('01-a.md', '# A\n\nOther words. Blocked by: 04'), file('02-b.md', '# B, too\n\nBlocked by: 04'), D)
    const [a, b] = [task('01-a.md'), task('02-b.md')]
    expect(waitsForAnswer(plan(), k.store)).toEqual([b.dedupeKey])
    expect(changesOf(plan(), k.store)).toMatchObject({ added: [], dropped: [], changed: [{ hasStarted: true, hasNewOrder: false }, { hasStarted: false, hasNewOrder: true }] })
    takeOver()
    expect(k.store.get(a.id)).toEqual(a)
    expect(k.store.get(b.id)).toMatchObject({ title: 'B, too', state: 'blocked', blockedBy: [task('04-d.md').dedupeKey] })
    // The file still has another title than the key says.
    expect(add(file('01-a.md', '# A\n\nOther words. Blocked by: 04'), file('02-b.md', '# B, too\n\nBlocked by: 04'), D).result).toBe('already added')
  })

  it('cancels what is gone, unless work on it has begun', () => {
    start(A, B, D)
    begin('01-a.md')
    const d = task('04-d.md').id
    add(file('02-b.md', '# B\n\nBlocked by: none'))
    takeOver()
    expect(k.store.get(d)?.state).toBe('cancelled')
    expect(task('01-a.md').state).toBe('waiting')
    expect(plan().tickets.map((ticket) => [ticket.file, ticket.dropped])).toEqual([['02-b.md', undefined], ['01-a.md', true]])
    expect(task('02-b.md').state).toBe('queued')
    expect(add(file('02-b.md', '# B\n\nBlocked by: none')).result).toBe('already added')

    // The cancelled task can't start again, so its file can't just come back.
    add(file('02-b.md', '# B\n\nBlocked by: none'), D)
    expect(changesOf(plan(), k.store)?.order.unclear).toMatchObject([{ file: '04-d.md', why: [expect.stringContaining('was cancelled')] }])
  })

  it('takes a ticket that moved to another repository for a new one', () => {
    start(A, B)
    const old = task('02-b.md').id
    const moved = [A, file('02-b.md', '# B\n\nRepo: web\nBlocked by: 01')]
    addTicketFolder(REPO, { name: 'export', files: moved }, k.store, { repositories: [REPO, 'your-name/web'] })
    expect(changesOf(plan(), k.store)).toMatchObject({ added: [{ repo: 'your-name/web' }], changed: [], dropped: [{ ticket: { file: '02-b.md' } }] })
    // This factory doesn't have it, so nothing may be taken over halfway.
    expect(takeOver).toThrow('your-name/web')
    expect(k.store.get(old)?.state).toBe('blocked')
  })

  it('holds only what an unclear order is about, until it is clear or you leave the changes', () => {
    start(A, B, D)
    add(A, file('02-b.md', '# B\n\nBlocked by: 03'), file('03-c.md', '# C\n\nBlocked by: 02'), D)
    expect(waitsForAnswer(plan(), k.store)).toEqual([task('02-b.md').dedupeKey])
    expect(takeOver).toThrow('Some tickets wait for each other')
    leaveChanges(1, 'lawrence', k.store)
    expect(waitsForAnswer(plan(), k.store)).toEqual([])
    expect(k.store.list()).toHaveLength(3)
    // The old files again are no change.
    add(A, B)
    expect(plan().next).toBeDefined()
    add(A, B, D)
    expect(plan().next).toBeUndefined()
  })

  it('asks once about everything behind a rejected task', () => {
    start(A, B, C, file('05-e.md', '# E\n\nBlocked by: 01, 04'), D)
    k.store.record(task('01-a.md').id, { state: 'rejected', reason: 'Not wanted' })
    k.runner.wake()
    expect(['02-b.md', '03-c.md', '05-e.md'].map((name) => task(name).state)).toEqual(['blocked', 'blocked', 'blocked'])
    const lost = lostIn(plan(), k.store)
    expect(lost).toMatchObject([{ task: { title: 'A', state: 'rejected' } }])
    expect(asksOf(plan(), { unclear: [], loops: [] }, lost)).toBe('"A" was rejected, and 3 tickets wait for it')

    answerLost(1, { blocker: lost[0]!.key, answer: 'go on', by: 'lawrence' }, k)
    expect([task('02-b.md'), task('03-c.md'), task('05-e.md')]).toMatchObject([{ state: 'queued' }, { state: 'blocked' }, { state: 'blocked', reason: 'It waits for 04-d.md' }])
    expect(lostIn(plan(), k.store)).toEqual([])
    // It stays so when the plan changes later.
    add(A, file('02-b.md', '# B\n\nOther words.\n\nBlocked by: 01'), C, file('05-e.md', '# E\n\nBlocked by: 01, 04'), D)
    takeOver()
    expect(task('02-b.md').state).toBe('queued')
  })

  it('cancels everything behind it, if you say so', () => {
    start(A, B, C, D)
    k.store.record(task('01-a.md').id, { state: 'cancelled' })
    k.runner.wake()
    answerLost(1, { blocker: task('01-a.md').dedupeKey, answer: 'cancel', by: 'lawrence' }, k)
    expect(['02-b.md', '03-c.md', '04-d.md'].map((name) => task(name).state)).toEqual(['cancelled', 'cancelled', 'queued'])
    expect(lostIn(plan(), k.store)).toEqual([])
  })
})
