import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { BRANCH_PREFIX } from '../settings.js'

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
    await this.#fetch(repo, copy, git)

    const main = await git('rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}')
    const branch = `${BRANCH_PREFIX}${taskId}`
    if (existsSync(worktree)) return { path: worktree, branch, base: await this.#unused(worktree, main, signal) }

    mkdirSync(path.dirname(worktree), { recursive: true })
    await git('worktree', 'prune')
    await git('worktree', 'add', '--quiet', '-b', branch, worktree, main)
    return { path: worktree, branch, base: main }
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
    const { stdout } = await promisify(execFile)('git', args, { cwd, env, signal, maxBuffer: 1 << 26 })
    return stdout.trim()
  } catch (err) {
    signal?.throwIfAborted()
    const { stderr, message } = err as { stderr?: string; message: string }
    throw new Error(`git ${args[0]} failed: ${stderr?.trim() || message}`)
  }
}
