import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { BRANCH_PREFIX } from '../settings.js'
import { stopProcessesWith } from './process-tree.js'

export interface Worktree {
  path: string
  branch: string
  /** The commit the branch started from. */
  base: string
}

/**
 * Kiln's own copy of each repository, and one worktree per task made from
 * it. Your checkouts are never touched.
 */
export class Repositories {
  /** Work on one copy happens one step at a time, because git locks it. */
  readonly #queues = new Map<string, Promise<unknown>>()
  readonly #cleaned = new Set<string>()

  constructor(
    private readonly dir: string,
    /** Where to fetch a repository from: a URL or a folder. Default: GitHub. */
    private readonly sources: Record<string, string> = {},
  ) {}

  /** Fetches the repository and gives the task a new branch and worktree
   * from its default branch. */
  async createWorktree(repo: string, taskId: number, worktree: string, signal?: AbortSignal): Promise<Worktree> {
    const before = this.#queues.get(repo) ?? Promise.resolve()
    const result = before.catch(() => {}).then(() => this.#create(repo, taskId, worktree, signal))
    this.#queues.set(repo, result)
    return result
  }

  async #create(repo: string, taskId: number, worktree: string, signal?: AbortSignal): Promise<Worktree> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((part) => /^\.+$/.test(part))) {
      throw new Error(`"${repo}" isn't a repository name like owner/name`)
    }
    const copy = path.join(this.dir, `${repo}.git`)
    const git = (...args: string[]) => runGit(copy, args, signal)
    await this.#cleanUp(copy)
    await this.#fetch(repo, copy, git)

    const main = await git('rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}')
    const branch = `${BRANCH_PREFIX}${taskId}`
    const hasBranch = async () => (await git('branch', '--list', branch)) !== ''

    // There while git makes the worktree. One left behind means it was cut off, before anyone could work there.
    const unfinished = `${worktree}.unfinished`
    if (existsSync(unfinished)) {
      rmSync(worktree, { recursive: true, force: true })
      await git('worktree', 'prune')
      if (await hasBranch()) await git('branch', '--quiet', '-D', branch)
      rmSync(unfinished)
    }

    if (existsSync(worktree)) return { path: worktree, branch, base: await this.#unused(worktree, main, signal) }
    if (await hasBranch()) throw new Error(`the branch ${branch} already exists in ${copy}. Rename it, then add the task again`)

    mkdirSync(path.dirname(worktree), { recursive: true })
    writeFileSync(unfinished, '')
    await git('worktree', 'prune')
    await git('worktree', 'add', '--quiet', '-b', branch, worktree, main)
    rmSync(unfinished)
    return { path: worktree, branch, base: main }
  }

  /** Once per start, clears what git left in Kiln's copy when Kiln or the computer stopped. Git itself can still be at
   * work. Only one Kiln uses this folder, so it is never another one's. */
  async #cleanUp(copy: string): Promise<void> {
    if (this.#cleaned.has(copy) || !existsSync(copy)) return
    await stopProcessesWith(` -C ${copy} `)
    rmSync(path.join(copy, 'config.lock'), { force: true })
    // Agents never change these, so no lock here belongs to one that is still at work.
    const fetched = path.join(copy, 'refs', 'remotes')
    const files = existsSync(fetched) ? readdirSync(fetched, { recursive: true, encoding: 'utf8' }) : []
    for (const file of files) if (file.endsWith('.lock')) rmSync(path.join(fetched, file), { force: true })
    this.#cleaned.add(copy)
  }

  /** Every step can be repeated, so being cut off halfway does no harm. */
  async #fetch(repo: string, copy: string, git: (...args: string[]) => Promise<string>): Promise<void> {
    mkdirSync(copy, { recursive: true })
    await git('init', '--quiet', '--bare')
    await git('config', 'remote.origin.url', this.sources[repo] ?? `https://github.com/${repo}.git`)
    await git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*')
    // Agents work in these worktrees and must not push. Kiln will push with its own command.
    await git('config', 'remote.origin.pushurl', 'disabled://agents-do-not-push')
    await git('fetch', '--quiet', '--prune', 'origin')
    await git('remote', 'set-head', 'origin', '--auto')
  }

  /** Kiln can stop between making a worktree and saving that it did. That
   * one is used again, and one that holds work never is. */
  async #unused(worktree: string, main: string, signal?: AbortSignal): Promise<string> {
    const problem = new Error(`${worktree} already holds other work. Move it away, then add the task again`)
    try {
      const head = await runGit(worktree, ['rev-parse', '--verify', 'HEAD'], signal)
      await runGit(worktree, ['merge-base', '--is-ancestor', head, main], signal)
      if ((await runGit(worktree, ['status', '--porcelain'], signal)) === '') return head
    } catch {
      signal?.throwIfAborted()
    }
    throw problem
  }
}

async function runGit(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  // A question from git would wait forever, since nobody is there to answer it.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  try {
    const { stdout } = await promisify(execFile)('git', ['-C', cwd, ...args], { env, signal, maxBuffer: 1 << 26 })
    return stdout.trim()
  } catch (err) {
    signal?.throwIfAborted()
    const { stderr, message } = err as { stderr?: string; message: string }
    throw new Error(`git ${args[0]} failed: ${stderr?.trim() || message}`)
  }
}
