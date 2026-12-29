import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRedactor } from '../../src/redact.js'
import { isClear, isRead, orderPrompt, type FolderFile } from '../../src/plan.js'
import { addTicketFolder, readTicketFolder } from '../../src/sources/folder.js'
import { TaskStore } from '../../src/store.js'

const REPO = 'me/app'
const file = (name: string, text: string): FolderFile => ({ name, text })
const SET = [
  file('issues/03-admin.md', '# 03: Refunds in admin\n\n**Blocked by:** 02 and 01-store.md'),
  file('issues/02-api.md', '# 02: Refund lines, in the API\n\n**Blocked by:** 01'),
  file('issues/01-store.md', '# 01: Store refunds\n\n**Blocked by:** None (can start immediately)'),
]

describe('a folder of tickets', () => {
  let store: TaskStore
  beforeEach(() => {
    store = new TaskStore(':memory:', createRedactor({ GH_TOKEN: 'ghp_secret123456' }))
  })
  afterEach(() => store.close())

  const read = (files: FolderFile[], name = 'refunds') => readTicketFolder(REPO, { name, files }, store.list())
  const add = (files: FolderFile[], name = 'refunds') => addTicketFolder(REPO, { name, files }, store)
  /** Each ticket by its file's name, with the files that it waits for. */
  const order = (files: FolderFile[]) => {
    const { tickets } = read(files)
    return Object.fromEntries(tickets.map((ticket) => [ticket.file, ticket.blockedBy.map((key) => tickets.find((other) => other.key === key)?.file ?? key)]))
  }
  const task = (source: string, dedupeKey: string, title: string) => store.add({ source, dedupeKey, repo: REPO, title, text: '', workflow: 'w' }).task

  it('reads the files in any order', () => {
    const expected = { '01-store.md': [], '02-api.md': ['01-store.md'], '03-admin.md': ['02-api.md', '01-store.md'] }
    expect(order(SET)).toEqual(expected)
    expect(order(SET.toReversed())).toEqual(expected)
  })

  it('takes a number for the one in this folder, and never for one of an older set', () => {
    task('markdown', 'markdown:01-old.md#aaaaaaaaaaaa', 'Old one')
    task('markdown', 'markdown:07-old.md#bbbbbbbbbbbb', 'Another old one')
    expect(order(SET)['02-api.md']).toEqual(['01-store.md'])
    const [ticket] = read([file('02-x.md', 'Blocked by: 07')]).tickets
    expect(ticket).toMatchObject({ blockedBy: [], unplaced: [{ words: '07' }] })
  })

  it('finds what is outside the folder by its name or as an issue', () => {
    task('markdown', 'markdown:07-old.md#bbbbbbbbbbbb', 'Another old one')
    task('github', 'github:me/app#1', 'An issue')
    expect(order([...SET, file('04-x.md', 'Blocked by: 07-old.md, #1, #2')])['04-x.md']).toEqual(['markdown:07-old.md#bbbbbbbbbbbb', 'github:me/app#1', '02-api.md'])
  })

  it('finds a title with a comma, and keeps what it can not place', () => {
    const { tickets } = read([...SET, file('04-x.md', 'Blocked by:\n\n- 02: Refund lines, in the API\n- 01 and the new server'), file('05-a.md', '# Same'), file('06-b.md', '# Same'), file('07-c.md', 'Blocked by: Same')])
    expect(tickets[3]).toMatchObject({ blockedBy: [tickets[1]?.key, tickets[0]?.key], unplaced: [{ words: 'the new server', why: 'Neither this folder nor Kiln has it' }] })
    expect(tickets[6]).toMatchObject({ blockedBy: [], unplaced: [{ words: 'Same', why: 'It can be 05-a.md or 06-b.md' }] })
  })

  it.each([
    ['01 (chips: @a, @b), 03 (due, in view)', ['01-words.md', '03-due.md']],
    ['01 (the words and chips) and 03', ['01-words.md', '03-due.md']],
    ['01 (needs 02, really), 03', ['01-words.md', '03-due.md']],
    ['01: More date words, and chips; 03: Due pages and dates', ['01-words.md', '03-due.md']],
    ['"Due pages and dates" and 02', ['03-due.md', '02-search.md']],
    ['[01: Words, chips](01-words.md) and [03](issues/03-due.md)', ['01-words.md', '03-due.md']],
    ['issues/01-words.md, issues/03-due.md', ['01-words.md', '03-due.md']],
    ['Tickets 1 and 3', ['01-words.md', '03-due.md']],
    ['01/02/03', ['01-words.md', '02-search.md', '03-due.md']],
    ['01 + 03', ['01-words.md', '03-due.md']],
    ['02 (and 01)', ['02-search.md', '01-words.md']],
    ['01 (words),\n03 (due)', ['01-words.md', '03-due.md']],
  ])('finds every blocker in "%s"', (words, expected) => {
    const set = [file('01-words.md', '# 01: More date words, and chips'), file('02-search.md', '# 02: Search'), file('03-due.md', '# 03: Due pages and dates')]
    const files = [...set, file('05-x.md', `# 05: X\n\n**Blocked by:** ${words}\n\n**Status:** ready-for-agent`)]
    expect(order(files)['05-x.md']).toEqual(expected)
    expect(read(files).tickets.at(-1)?.unplaced).toEqual([])
  })

  it.each([['01 (old, small), the server (new)', 'the server (new)'], ['[02](issues/02-api.md), the server', 'the server'], ['the server, issues/01-store.md', 'the server']])('never hides what it can not place in "%s"', (words, missing) => {
    const ticket = read([...SET, file('04-x.md', `Blocked by: ${words}`)]).tickets.at(-1)
    expect(ticket?.blockedBy).toHaveLength(1)
    expect(ticket?.unplaced).toMatchObject([{ words: missing }])
  })

  it('leaves out and names what is no ticket, and takes its name from the spec', () => {
    const spec = file('spec.md', '# Partial refunds\n\nBlocked by: legal')
    const plan = read([...SET, spec, file('notes.md', 'Some thoughts'), file('issues/deep/08-x.md', ''), file('photo.png', '')])
    expect(plan).toMatchObject({ title: 'Partial refunds', leftOut: ['notes.md', 'spec.md'] })
    expect(plan.tickets).toHaveLength(3)
    expect(read([file('fix-login.md', 'Blocked by: none')]).tickets).toHaveLength(1)
    expect(read(SET).title).toBe('Refunds')
    expect(read(SET, 'issues').title).toBe('01: Store refunds and 2 more')
  })

  it('has tickets for more than one repository, which wait for each other', () => {
    const many = ['me/app', 'me/web', 'me/api', 'you/api']
    const at = (...files: FolderFile[]) => readTicketFolder(REPO, { name: 'refunds', files }, store.list(), many).tickets
    store.add({ source: 'markdown', dedupeKey: 'markdown:09-far.md#cccccccccccc', repo: 'me/web', title: 'Far', text: '', workflow: 'w' })
    store.add({ source: 'github', dedupeKey: 'github:me/web#1', repo: 'me/web', title: 'An issue', text: '', workflow: 'w' })
    task('github', 'github:me/app#1', 'An issue')
    const tickets = at(
      file('01-a.md', 'Blocked by: none'),
      file('02-b.md', '**Repo:** `Web` (the page)\n**Blocked by:** 01, #1'),
      file('03-c.md', '---\nrepo: me/web\n---\n\nBlocked by: 02, me/app#1, 09-far.md'),
      file('04-d.md', '## Repository\n\nhttps://github.com/me/api\n\n## Blocked by\n\n- 03'),
      file('05-e.md', 'Repos: app and me/web\nBlocked by: none'),
      file('06-f.md', 'Repo: api\nBlocked by: none'),
      file('07-g.md', 'Repo: me/gone\nBlocked by: none'),
      file('08-h.md', 'Repo: me/app\nBlocked by: Far\n\n```\nRepo: me/web\n```'),
    )
    expect(tickets.map(({ repo }) => repo)).toEqual([undefined, 'me/web', 'me/web', 'me/api', undefined, undefined, undefined, undefined])
    expect(tickets[1]?.blockedBy).toEqual([tickets[0]?.key, 'github:me/web#1'])
    expect(tickets[2]?.blockedBy).toEqual([tickets[1]?.key, 'github:me/app#1', 'markdown:09-far.md#cccccccccccc'])
    expect(tickets[3]?.blockedBy).toEqual([tickets[2]?.key])
    expect(tickets[7]).toMatchObject({ blockedBy: ['markdown:09-far.md#cccccccccccc'] })
    expect(tickets.map(({ refused }) => refused)).toEqual([
      undefined, undefined, undefined, undefined,
      'It names more than one repository: me/app and me/web. Split it into one ticket for each',
      'It names the repository api, which can be me/api or you/api',
      "It names the repository me/gone, which the factory doesn't list",
      undefined,
    ])
  })

  it('asks for more than the order when a ticket names a wrong repository', () => {
    const { plan, order } = add([file('01-a.md', 'Repo: me/gone\nBlocked by: none')])
    expect(orderPrompt(plan, order)).toContain("can't be built as they are:\n\n- 01-a.md: It names the repository me/gone, which the factory doesn't list.\n\nCorrect what is wrong with their repositories")
  })

  it('refuses a folder without tickets, an empty ticket and two files with one name', () => {
    expect(() => read([file('notes.md', 'x')])).toThrow('refunds has no tickets')
    expect(() => read([file('01-x.md', ' ')])).toThrow('01-x.md is empty')
    expect(() => read([file('01-x.md', 'a'), file('issues/01-X.md', 'b')])).toThrow('two files named')
  })

  it('makes one plan of the same folder, with what the files say now', () => {
    const secret = [...SET, file('04-key.md', 'Use ghp_secret123456')]
    expect(add(secret)).toMatchObject({ result: 'added', plan: { id: 1 } })
    expect(add(secret.toReversed())).toMatchObject({ result: 'already added', plan: { id: 1 } })
    const changed = add([...SET.slice(0, 2), file('issues/01-store.md', '# Store all refunds'), file('04-new.md', '# New')], 'moved')
    expect(changed).toMatchObject({ result: 'changed', plan: { id: 1, title: 'Moved' } })
    expect(store.plans()).toHaveLength(1)
    expect(store.plan(1)?.tickets.map(({ title }) => title)).toContain('Store all refunds')
    expect(store.list()).toEqual([])
    expect(JSON.stringify(add(secret))).not.toContain('ghp_secret')
  })

  it('finds every ticket whose order is not clear, and says why', () => {
    const lost = task('markdown', 'markdown:lost.md#aaaaaaaaaaaa', 'Lost')
    store.record(lost.id, { state: 'cancelled' })
    const { plan, order } = add([...SET, file('04-x.md', '# No word'), file('05-x.md', 'Blocked by: legal'), file('06-x.md', 'Blocked by: lost.md')])
    expect(order).toMatchObject({
      loops: [],
      unclear: [
        { file: '04-x.md', saysNothing: true, why: ["It doesn't say what it waits for"] },
        { file: '05-x.md', saysNothing: false, why: ['It says it is blocked by "legal". Neither this folder nor Kiln has it'] },
        { file: '06-x.md', saysNothing: false, why: ['It waits for lost.md, whose task was cancelled'] },
      ],
    })
    expect(orderPrompt(plan, order)).toContain("- 04-x.md: It doesn't say what it waits for.\n- 05-x.md")
    expect(isClear(add(SET).order)).toBe(true)
  })

  it('names each loop once, also one through a task outside the plan', () => {
    const a = [file('01-a.md', 'Blocked by: 02'), file('02-b.md', 'Blocked by: 01'), file('03-c.md', 'Blocked by: 01'), file('04-d.md', 'Blocked by: 04')]
    expect(add(a).order).toEqual({
      unclear: [],
      loops: ['These wait for each other, so none of them can start: 01-a.md → 02-b.md → 01-a.md', 'These wait for each other, so none of them can start: 04-d.md → 04-d.md'],
    })
    const key = read([file('09-x.md', 'x')]).tickets[0]!.key
    store.add({ source: 'markdown', dedupeKey: 'markdown:out.md#cccccccccccc', repo: REPO, title: 'Out', text: '', workflow: 'w', blockedBy: [key] })
    expect(add([file('09-x.md', 'Blocked by: out.md'.replace('Blocked', '# 09 x\n\nBlocked'))], 'other').order.loops).toEqual([])
    expect(add([file('09-x.md', 'x\n\nBlocked by: out.md')], 'other').order.loops[0]).toContain('09-x.md → out.md → 09-x.md')
  })

  it('keeps your answer until the ticket changes', () => {
    const files = [...SET, file('04-x.md', 'No word')]
    const { plan } = add(files)
    const { id, createdAt: _, updatedAt: __, ...content } = plan
    store.changePlan(id, { ...content, waitsForNothing: [plan.tickets[3]!.key] })
    expect(isClear(add([...files, file('05-y.md', 'Blocked by: 04')]).order)).toBe(true)
    expect(add([...SET, file('04-x.md', 'Still no word')]).order.unclear).toHaveLength(1)
  })

  it('never puts a ticket into two plans', () => {
    add(SET)
    const others = ['11-a.md', '12-b.md', '13-c.md'].map((name) => file(name, 'x'))
    expect(() => add([...others, SET[2]!], 'other')).toThrow('01-store.md in plan 1 (Refunds)')
    add(others, 'other')
    expect(() => add([...others, ...SET])).toThrow('another plan')
    expect(store.removePlan(1)).toBe(true)
    expect(add([...others, ...SET])).toMatchObject({ result: 'changed', plan: { id: 2 } })
  })
})

it('reads only markdown at the top and in a folder for tickets', () => {
  const names = ['01.md', 'issues/01.md', 'Tickets/01.markdown', 'a/01.md', 'issues/a/01.md', '01.txt', '.hidden.md']
  expect(names.filter(isRead)).toEqual(['01.md', 'issues/01.md', 'Tickets/01.markdown'])
})
