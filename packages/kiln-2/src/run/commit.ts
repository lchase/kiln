import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { HANDOVER, isHandover } from './files.js'
import { stopProcessesWith } from './process-tree.js'

/*
 * Git on files that an agent wrote. The agent worked in a sandbox and git works outside of it, so nothing in the
 * worktree may decide what git runs:
 * - Git's own folder is outside the worktree, and is found without reading anything in there.
 * - Your git settings, hooks and filters are left out, because a `.gitattributes` could start them.
 * - A repository inside the worktree is refused, because git would go into it and follow its settings.
 */

const NO_SETTINGS = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
const SAFE = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.attributesFile=/dev/null', 'commit.gpgSign=false', 'gc.auto=0', 'maintenance.auto=false']
export const SAFE_GIT = { env: NO_SETTINGS, args: SAFE.flatMap((setting) => ['-c', setting]) }

/** Every folder for files to hand over, at any depth. */
const HANDOVERS = [`:(top,glob)**/${HANDOVER}`, `:(top,glob)**/${HANDOVER}/**`]

export interface Author {
  name: string
  email: string
}

const KILN: Author = { name: 'Kiln', email: 'kiln@localhost' }

/** You, as your own git settings say it. */
export async function readAuthor(): Promise<Author> {
  const read = async (key: string) => {
    try {
      return (await promisify(execFile)('git', ['config', '--global', key])).stdout.trim()
    } catch {
      return ''
    }
  }
  const [name, email] = [await read('user.name'), await read('user.email')]
  return name && email ? { name, email } : KILN
}

/** Git's own folder for a worktree of `copy`. Git keeps the way back in there, where no agent can write. */
function gitDirOf(copy: string, worktree: string): string {
  const real = realpathSync(worktree)
  const all = path.join(copy, 'worktrees')
  for (const name of existsSync(all) ? readdirSync(all) : []) {
    const back = path.join(all, name, 'gitdir')
    if (!existsSync(back)) continue
    const folder = path.dirname(readFileSync(back, 'utf8').trim())
    if (existsSync(folder) && realpathSync(folder) === real) return realpathSync(path.join(all, name))
  }
  throw new Error(`${copy} doesn't know the worktree ${worktree}`)
}

/** Puts the worktree's `.git` back when an agent changed it, so the next one starts in the right repository. */
export function restoreGitFile(copy: string, worktree: string): void {
  const file = path.join(worktree, '.git')
  const text = `gitdir: ${gitDirOf(copy, worktree)}\n`
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, 'utf8') === text) return
  rmSync(file, { recursive: true, force: true })
  // `wx` never follows a link that is there.
  writeFileSync(file, text, { flag: 'wx' })
}

/** Commits everything that changed in the worktree, and deletes new files that were only to be handed over. Gives the
 * branch's newest commit, also when nothing changed. */
export async function commitAll(copy: string, worktree: string, message: string, author: Author): Promise<string> {
  const gitDir = gitDirOf(copy, worktree)
  const place = `--git-dir=${gitDir}`
  await clearLocks(gitDir, place)
  restoreGitFile(copy, worktree)

  const git = async (...args: string[]) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...SAFE_GIT.env,
      GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
    }
    try {
      const all = [place, `--work-tree=${worktree}`, ...SAFE_GIT.args, ...args]
      return (await promisify(execFile)('git', all, { cwd: worktree, env, maxBuffer: 1 << 28 })).stdout
    } catch (err) {
      const { stderr, message } = err as { stderr?: string; message: string }
      throw new Error(`git ${args[0]} failed: ${stderr?.trim() || message}`)
    }
  }
  const list = async (...args: string[]) => (await git('ls-files', '-z', ...args)).split('\0').filter(Boolean)

  // Kiln took those at the top already. Any others are in a folder where it doesn't look, and are no part of the change.
  await git('clean', '--quiet', '-ffd', '--', ...HANDOVERS)

  // Git lists a repository that it doesn't know yet as a folder, and one that it knows with this mode.
  const unknown = (await list('--others', '--exclude-standard')).filter((name) => name.endsWith('/'))
  const known = (await list('--stage')).flatMap((line) => (line.startsWith('160000 ') ? [line.slice(line.indexOf('\t') + 1)] : []))
  const inside = [...unknown, ...known.filter((name) => lstatSync(path.join(worktree, name, '.git'), { throwIfNoEntry: false }))]
  if (inside.length > 0) {
    throw new Error(`there is another git repository in ${inside.map((name) => name.replace(/\/$/, '')).join(', ')}, which Kiln can't commit safely`)
  }

  await git('add', '--all')
  const staged = await git('diff', '--cached', '--name-only', '-z', '--ignore-submodules=all')
  if (staged !== '') await git('commit', '--quiet', '--no-verify', '--message', message)
  return (await git('rev-parse', '--verify', 'HEAD')).trim()
}

/** What merging `theirs` into `ours` would leave. It touches no worktree and no branch. */
export async function tryMerge(copy: string, ours: string, theirs: string): Promise<{ tree: string; conflicts: string[] }> {
  const args = ['-C', copy, ...SAFE_GIT.args, 'merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', '--allow-unrelated-histories', ours, theirs]
  const read = (out: string) => {
    const [tree = '', ...names] = out.split('\0').filter(Boolean)
    return { tree, conflicts: [...new Set(names)] }
  }
  try {
    return read((await promisify(execFile)('git', args, { env: { ...process.env, ...SAFE_GIT.env }, maxBuffer: 1 << 28 })).stdout)
  } catch (err) {
    const { code, stdout, stderr, message } = err as { code?: unknown; stdout?: string; stderr?: string; message: string }
    // It ends like this when there are conflicts.
    if (code === 1 && stdout) return read(stdout)
    throw new Error(`git merge-tree failed: ${stderr?.trim() || message}`)
  }
}

/** Merges `theirs` into `ours`, and puts the worktree and its branch there. Files that conflict are committed with git's
 * markers in them. Done again after a stop, it starts over from `ours`. */
export async function mergeInto(copy: string, worktree: string, { ours, theirs, message, author }: { ours: string; theirs: string; message: string; author: Author }): Promise<{ commit: string; conflicts: string[] }> {
  const gitDir = gitDirOf(copy, worktree)
  const place = `--git-dir=${gitDir}`
  await clearLocks(gitDir, place)
  restoreGitFile(copy, worktree)
  const git = async (...args: string[]) => {
    const who = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email }
    const all = [place, `--work-tree=${worktree}`, ...SAFE_GIT.args, ...args]
    try {
      return (await promisify(execFile)('git', all, { cwd: worktree, env: { ...process.env, ...SAFE_GIT.env, ...who }, maxBuffer: 1 << 28 })).stdout.trim()
    } catch (err) {
      const { stderr, message } = err as { stderr?: string; message: string }
      throw new Error(`git ${args[0]} failed: ${stderr?.trim() || message}`)
    }
  }
  // Without work of its own, the task simply starts from the newest.
  const isBehind = (await git('merge-base', ours, theirs)) === ours
  const { tree, conflicts } = isBehind ? { tree: '', conflicts: [] } : await tryMerge(copy, ours, theirs)
  const commit = isBehind ? theirs : await git('commit-tree', tree, '-p', ours, '-p', theirs, '-m', message)
  await git('reset', '--quiet', '--hard', commit)
  return { commit, conflicts }
}

/** Puts the worktree and its branch at a commit that is in `copy` already, and gives the one it was at. */
export async function moveTo(copy: string, worktree: string, commit: string): Promise<string> {
  const gitDir = gitDirOf(copy, worktree)
  const place = `--git-dir=${gitDir}`
  await clearLocks(gitDir, place)
  restoreGitFile(copy, worktree)
  const before = await gitIn(copy, worktree, 'rev-parse', 'HEAD')
  await gitIn(copy, worktree, 'reset', '--quiet', '--hard', commit)
  return before
}

/** Deletes files that were never committed. Those that the repository ignores stay, such as its packages. */
export async function clearAll(copy: string, worktree: string): Promise<void> {
  await gitIn(copy, worktree, 'clean', '--quiet', '-ffd')
}

async function gitIn(copy: string, worktree: string, ...args: string[]): Promise<string> {
  const place = [`--git-dir=${gitDirOf(copy, worktree)}`, `--work-tree=${worktree}`]
  const { stdout } = await promisify(execFile)('git', [...place, ...SAFE_GIT.args, ...args], { cwd: worktree, env: { ...process.env, ...SAFE_GIT.env }, maxBuffer: 1 << 28 })
  return stdout.trim()
}

/** The files that differ from the commit `since`, new and deleted ones too, but not new ones that are only handed over. */
export async function changedFiles(copy: string, worktree: string, since: string): Promise<string[]> {
  const place = [`--git-dir=${gitDirOf(copy, worktree)}`, `--work-tree=${worktree}`]
  const list = async (...args: string[]) => {
    const env = { ...process.env, ...SAFE_GIT.env, GIT_OPTIONAL_LOCKS: '0' }
    const { stdout } = await promisify(execFile)('git', [...place, ...SAFE_GIT.args, ...args], { cwd: worktree, env, maxBuffer: 1 << 28 })
    return stdout.split('\0').filter(Boolean)
  }
  const known = await list('diff', '--name-only', '--no-renames', '--ignore-submodules=all', '-z', since, '--')
  return [...known, ...(await list('ls-files', '-z', '--others', '--exclude-standard')).filter((name) => !isHandover(name))]
}

/** New files to hand over that an agent put in a folder further down, where Kiln doesn't take them. */
export async function misplacedFiles(copy: string, worktree: string): Promise<string[]> {
  const names = await gitIn(copy, worktree, 'ls-files', '-z', '--others', '--', ...HANDOVERS)
  return names.split('\0').filter((name) => name !== '' && !name.startsWith(`${HANDOVER}/`))
}

/** Kiln can have been stopped while git worked. Agents can't write there, so a lock is never one of theirs. */
async function clearLocks(gitDir: string, place: string): Promise<void> {
  const locks = ['index.lock', 'HEAD.lock'].map((name) => path.join(gitDir, name))
  const head = /^ref: (.+)$/m.exec(readFileSync(path.join(gitDir, 'HEAD'), 'utf8'))?.[1]
  if (head) locks.push(path.join(gitDir, '..', '..', `${head}.lock`))
  // One that has only just started has no lock yet. Without the space, this would also stop git in `worktree1`.
  await stopProcessesWith(`${place} `)
  for (const lock of locks) rmSync(lock, { force: true })
}
