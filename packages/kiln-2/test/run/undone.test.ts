import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Repositories } from '../../src/run/repos.js'
import { undoneIn } from '../../src/task.js'
import { REPO, setup } from './setup.js'

const DAY = 24 * 60 * 60 * 1000
const START = Date.parse('2026-10-01T12:00:00Z')
const day = (days: number) => new Date(START + days * DAY)

const CODE = `export function exportNotes(notes: Note[], format: 'csv' | 'json') {
  if (format === 'json') return JSON.stringify(notes, null, 2)
  const header = ['title', 'created', 'text'].join(',')
  const rows = notes.map((note) => [note.title, note.created, quoted(note.text)].join(','))
  return [header, ...rows].join('\\n')
}
`

describe('looking back at merged work', () => {
  let k: ReturnType<typeof setup>
  let id: number
  beforeEach(() => {
    k = setup()
  })
  afterEach(async () => {
    k.runner.close()
    await k.runner.idle()
    k.store.close()
  })

  const git = (at: Date, ...args: string[]) =>
    execFileSync('git', ['-C', k.repo, '-c', 'user.name=Maria', '-c', 'user.email=m@example.com', ...args], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: at.toISOString(), GIT_AUTHOR_DATE: at.toISOString() } }).trim()
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(k.repo, name)), { recursive: true })
    writeFileSync(path.join(k.repo, name), text)
  }
  const commit = (days: number, message: string) => {
    git(day(days), 'add', '-A')
    git(day(days), 'commit', '--quiet', '--allow-empty', '-m', message)
    return git(day(days), 'rev-parse', 'HEAD')
  }
  /** Merges the task's change as pull request #7, as one commit or with a merge commit. */
  const merge = async (how: 'squash' | 'merge' = 'squash', files: Record<string, string> = { 'src/export.ts': CODE }) => {
    id = k.add('Export notes')
    const repositories = new Repositories(path.join(k.home, 'repos'), { [REPO]: k.repo })
    const { branch, base } = await repositories.createWorktree(REPO, id, k.worktree(id))
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(k.worktree(id), name)), { recursive: true })
      writeFileSync(path.join(k.worktree(id), name), text)
    }
    const last = await repositories.commit(REPO, k.worktree(id), 'build: Export notes')
    git(day(0), 'fetch', '--quiet', path.join(k.home, 'repos', `${REPO}.git`), branch)
    if (how === 'merge') git(day(0), 'merge', '--quiet', '--no-ff', '-m', 'Merge pull request #7 from me/kiln-1\n\nExport notes', 'FETCH_HEAD')
    else {
      git(day(0), 'merge', '--quiet', '--squash', 'FETCH_HEAD')
      commit(0, 'Export notes (#7)')
    }
    const merged = git(day(0), 'rev-parse', 'HEAD')
    k.store.record(id, { branch, baseCommit: base, factoryVersion: 'v', pullRequest: `https://github.com/${REPO}/pull/7`, state: 'running', events: [{ type: 'visit.finished', visit: 'build#1', output: {}, commit: last }] })
    k.store.record(id, { state: 'done', events: [{ type: 'pull_request.merged', commit: merged }] })
    return merged
  }
  /** A new runner fetches again. */
  const look = async (days: number) => {
    k.runner.close()
    k.runner = k.newRunner()
    await k.runner.lookBack(day(days))
    return undoneIn(k.store.history(id))
  }

  it.each(['squash', 'merge'] as const)('finds what `git revert` undid after a %s', async (how) => {
    const merged = await merge(how)
    expect(await look(1)).toEqual({})
    git(day(2), 'revert', '--no-edit', ...(how === 'merge' ? ['-m', '1'] : []), merged)
    const revert = git(day(2), 'rev-parse', 'HEAD')
    expect(await look(3)).toEqual({ undone: { how: 'reverted', commit: revert, by: 'Maria', at: expect.any(String) } })
    // Nothing new, so nothing is written down.
    const entries = k.store.history(id).length
    await look(4)
    expect(k.store.history(id)).toHaveLength(entries)
    expect(k.store.recordOf(id)).toMatchObject({ result: 'merged', afterwards: { undone: { how: 'reverted' } } })
  })

  it("finds what GitHub's button reverted, but not the revert of another one", async () => {
    await merge()
    commit(1, 'Revert "Something" (#8)\n\nReverts your-name/your-repo#70')
    commit(1, 'Revert "Something" (#9)\n\nReverts your-name/other#7')
    commit(1, 'Talk about it (#10)\n\nThis is what Reverts #7 would mean')
    expect(await look(2)).toEqual({})
    commit(3, 'Revert "Export notes" (#11)\n\nReverts Your-Name/your-repo#7')
    expect(await look(4)).toMatchObject({ undone: { how: 'reverted', by: 'Maria' } })
  })

  it.each([
    ['as one commit', ['Revert "Revert "Export notes"" (#12)\n\nReverts your-name/your-repo#11']],
    ['with a merge of its own', ['Revert "Revert "Export notes""\n\nThis reverts commit HASH.']],
  ])('forgets a revert that was reverted too, %s', async (_how, messages) => {
    await merge()
    const revert = commit(1, 'Revert "Export notes" (#11)\n\nReverts your-name/your-repo#7')
    expect(await look(2)).toMatchObject({ undone: { how: 'reverted' } })
    for (const message of messages) commit(3, message.replace('HASH', revert))
    expect(await look(4)).toEqual({})
    expect(k.store.recordOf(id)).not.toHaveProperty('afterwards')
  })

  it('knows a revert by the pull request that a merge commit names', async () => {
    await merge()
    commit(1, 'Revert "Export notes"\n\nReverts your-name/your-repo#7')
    commit(1, 'Merge pull request #11 from me/revert-7\n\nRevert "Export notes"')
    commit(2, 'Revert "Revert "Export notes"" (#12)\n\nReverts your-name/your-repo#11')
    expect(await look(3)).toEqual({})
  })

  it("doesn't count what happens after 30 days, also when Kiln looks much later", async () => {
    const merged = await merge()
    git(day(31), 'revert', '--no-edit', merged)
    expect(await look(200)).toEqual({ isFinal: true })
    const entries = k.store.history(id).length
    await look(201)
    expect(k.store.history(id)).toHaveLength(entries)
  })

  it('finds a change whose lines are mostly gone, only after 30 days', async () => {
    await merge()
    write('src/export.ts', `${CODE.split('\n')[0]}\n  return notes\n}\n`)
    commit(5, 'Do it in another way')
    expect(await look(29)).toEqual({})
    expect(await look(31)).toEqual({ undone: { how: 'rewritten' }, isFinal: true })
  })

  it("doesn't count files that were moved, split or formatted in another way", async () => {
    await merge('squash', { 'src/export.ts': CODE, 'package-lock.json': '{\n  "one-long-name": "1.0.0",\n  "another-name": "1.0.0",\n  "third-long-name": "1.0.0",\n  "fourth-name": "1"\n}\n' })
    rmSync(path.join(k.repo, 'src/export.ts'))
    const [first, json, header, ...rest] = CODE.split('\n')
    write('lib/new/export.ts', [first, `\t${json!.trim().replace('return JSON', 'return\n\t\tJSON').replaceAll("'", '"')};`, ''].join('\n'))
    write('lib/new/csv.ts', [header, ...rest].join('\n').replaceAll(', ', ',\n    ').replaceAll("'", '"'))
    write('package-lock.json', '{}\n')
    commit(5, 'Move it')
    expect(await look(31)).toEqual({ isFinal: true })
  })

  it('takes your word that it was not its fault, and leaves other repositories alone', async () => {
    const merged = await merge()
    expect(k.runner.excuse(id, 'me', true)).toBe(false)
    git(day(2), 'revert', '--no-edit', merged)
    await look(3)
    expect(k.runner.excuse(id, 'me', true)).toBe(true)
    expect(k.store.recordOf(id)?.afterwards).toMatchObject({ undone: { how: 'reverted' }, isExcused: true })
    expect(await look(31)).toMatchObject({ isExcused: true, isFinal: true })
    k.runner.excuse(id, 'me', false)
    expect(k.store.recordOf(id)?.afterwards).not.toHaveProperty('isExcused')

    await merge('squash', { 'src/other.ts': CODE })
    const file = path.join(k.factoryDir, 'factory.yaml')
    writeFileSync(file, readFileSync(file, 'utf8').replace('name: your-repo', 'name: another'))
    expect(await look(40)).toEqual({})
  })

  it('looks at the others when it fails for one', async () => {
    await merge()
    const broken = id
    k.store.record(broken, { baseCommit: 'f'.repeat(40) })
    await merge('squash', { 'src/other.ts': CODE.replaceAll('notes', 'pages') })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await look(31)).toEqual({ isFinal: true })
    expect(undoneIn(k.store.history(broken))).toEqual({})
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`task ${broken}`), expect.any(String))
    errors.mockRestore()
  })

  it('tries again after a problem', async () => {
    await merge()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    execFileSync('mv', [k.repo, `${k.repo}.away`])
    expect(await look(31)).toEqual({})
    expect(errors).toHaveBeenCalledWith(expect.stringContaining(REPO), expect.any(String))
    execFileSync('mv', [`${k.repo}.away`, k.repo])
    expect(await look(31)).toEqual({ isFinal: true })
    errors.mockRestore()
  })
})
