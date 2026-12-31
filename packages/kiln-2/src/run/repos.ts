import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { BRANCH_PREFIX } from '../settings.js'
import { changedFiles, clearAll, commitAll, mergeInto, misplacedFiles, moveTo, readAuthor, restoreGitFile, SAFE_GIT, tryMerge, type Author } from './commit.js'
import { stopProcessesWith } from './process-tree.js'
import { changedFilesBetween, diffOf, linesShown, type LineRange } from './diff.js'
import { narrow, type Narrowed } from './narrow.js'
import { findOldCode, putBack, type OldCode } from './new-tests.js'
import { findUndone, type LookedBack, type MergedChange } from './undone.js'
import { testChanges } from './test-changes.js'
import type { ChangedFile, FileDiff, MainNews, NewTests, TestChanges } from '../task.js'

export interface Worktree {
  path: string
  branch: string
  /** The commit the branch started from. */
  base: string
}

/** What someone else did to the branch of a pull request. */
export interface TakenOver {
  commit: string
  /** The newest commit of the main branch that it has. */
  base?: string
  /** How many they added. Missing when they rewrote what was there. */
  commits?: number
  /** The authors, as git names them. */
  by: string[]
}

/** Git couldn't push. The message has git's own words. */
export class PushRefusedError extends Error {
  override name = 'PushRefusedError'
}

/** What is known about the code of a task that was merged. */
export interface MergedWork {
  task: number
  pull: number
  /** The newest commit of the main branch that Kiln gave it. */
  base: string
  /** The first and the last commit of its own. */
  first?: string
  last: string
  /** What the merge left on the main branch. */
  merged?: string
}

/** Git never cleans up what has a name. */
const keptRef = (task: number) => `refs/kiln2/past/${task}`

/**
 * Kiln's own copy of each repository, and one worktree per task made from
 * it. Your checkouts are never touched.
 */
export class Repositories {
  /** Work on one copy happens one step at a time, because git locks it. */
  readonly #queues = new Map<string, Promise<unknown>>()
  readonly #cleaned = new Set<string>()
  /** When each was fetched last. */
  readonly #fetched = new Map<string, number>()
  #author: Promise<Author> | undefined

  constructor(
    private readonly dir: string,
    /** Where to fetch a repository from: a URL or a folder. Default: GitHub. */
    private readonly sources: Record<string, string> = {},
  ) {}

  async #inTurn<T>(repo: string, work: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(repo) ?? Promise.resolve()
    const result = before.catch(() => {}).then(work)
    this.#queues.set(repo, result)
    return result
  }

  async #newestMain(repo: string, signal?: AbortSignal, maxAge = 0): Promise<{ branch: string; commit: string }> {
    const copy = this.#copyOf(repo)
    const git = (...args: string[]) => runGit(copy, args, signal)
    await this.#cleanUp(copy)
    if (Date.now() - (this.#fetched.get(repo) ?? -Infinity) >= maxAge) await this.#fetch(repo, copy, git)
    const ref = await git('symbolic-ref', 'refs/remotes/origin/HEAD')
    return { branch: ref.replace('refs/remotes/origin/', ''), commit: await git('rev-parse', '--verify', `${ref}^{commit}`) }
  }

  async #commitsSince(repo: string, base: string, commit: string): Promise<number> {
    return Number(await this.#reader(repo)(['rev-list', '--count', `${base}..${commit}`]))
  }

  /** Fetches the repository and gives the task a new branch and worktree
   * from its default branch. */
  async createWorktree(repo: string, taskId: number, worktree: string, signal?: AbortSignal): Promise<Worktree> {
    return this.#inTurn(repo, () => this.#create(repo, taskId, worktree, signal))
  }

  /** The same for a pull request that Kiln didn't open: its code as it is now. `base` is where it left the branch `into`. */
  async createReview(repo: string, taskId: number, worktree: string, { number, into }: { number: number; into: string }, signal?: AbortSignal): Promise<Worktree & { commit: string }> {
    return this.#inTurn(repo, async () => {
      const copy = this.#copyOf(repo)
      const found = await this.#create(repo, taskId, worktree, signal, () => this.#fetchPull(copy, number, signal))
      return { ...found, base: await this.#leftAt(copy, { number, into }, found.base, signal), commit: found.base }
    })
  }

  /** Whether `commit` is still part of what `later` is made of. */
  async leadsTo(repo: string, commit: string, later: string): Promise<boolean> {
    return (await this.#reader(repo)(['merge-base', '--is-ancestor', commit, later]).catch(() => undefined)) !== undefined
  }

  /** Moves a review to what the pull request has now. */
  async updateReview(repo: string, worktree: string, { number, into }: { number: number; into: string }, signal?: AbortSignal): Promise<{ base: string; commit: string }> {
    return this.#inTurn(repo, async () => {
      const copy = this.#copyOf(repo)
      await this.#newestMain(repo, signal)
      const commit = await this.#fetchPull(copy, number, signal)
      const base = await this.#leftAt(copy, { number, into }, commit, signal)
      await moveTo(copy, worktree, commit)
      await clearAll(copy, worktree)
      return { base, commit }
    })
  }

  /** The code that a pull request would leave, and the one without it. It is merged with the newest of the branch that it goes into,
   * unless they conflict. Then both are as when the pull request was made. */
  async withAndWithout(repo: string, pull: { number: number; into: string }, commit: string, signal?: AbortSignal): Promise<{ main: string; tested: string; hasConflicts?: true }> {
    return this.#inTurn(repo, async () => {
      const copy = this.#copyOf(repo)
      const git = (...args: string[]) => runGit(copy, args, signal, SAFE_GIT.env)
      const newest = await this.#newestMain(repo, signal, 60_000)
      const main = (await git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${pull.into}^{commit}`).catch(() => signal?.throwIfAborted())) || newest.commit
      const base = await this.#leftAt(copy, pull, commit, signal)
      if (base === main) return { main, tested: commit }
      const { tree, conflicts } = await tryMerge(copy, main, commit)
      if (conflicts.length > 0) return { main: base, tested: commit, hasConflicts: true }
      const { name, email } = await (this.#author ??= readAuthor())
      return { main, tested: await git('-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit-tree', tree, '-p', main, '-p', commit, '-m', `Merge pull request #${pull.number}`) }
    })
  }

  /** Where a pull request left the branch that it goes into. */
  async #leftAt(copy: string, { number, into }: { number: number; into: string }, commit: string, signal?: AbortSignal): Promise<string> {
    const git = (...args: string[]) => runGit(copy, args, signal, SAFE_GIT.env)
    // Without its branch, which may be gone, the main one is the best guess.
    const target = await git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${into}^{commit}`).catch(() => signal?.throwIfAborted())
    const base = await git('merge-base', target || 'refs/remotes/origin/HEAD', commit).catch(() => signal?.throwIfAborted())
    if (!base) throw new Error(`pull request #${number} has no commit in common with ${into}, so Kiln can't tell what it changes`)
    return base
  }

  /** The newest commit of a pull request. GitHub keeps this name even when its branch is gone, or in a fork. */
  async #fetchPull(copy: string, number: number, signal?: AbortSignal): Promise<string> {
    const ref = `refs/kiln2/pull/${number}`
    await runGit(copy, ['fetch', '--quiet', 'origin', `+refs/pull/${number}/head:${ref}`], signal)
    return runGit(copy, ['rev-parse', '--verify', `${ref}^{commit}`], signal, SAFE_GIT.env)
  }

  /** Gives a stage its own copy of the files as they are in this commit. One that is there already is kept, so the
   * same stage can go on in it. */
  async createCopy(repo: string, folder: string, commit: string, signal?: AbortSignal): Promise<void> {
    await this.#inTurn(repo, () => this.#addCopy(this.#copyOf(repo), folder, commit, signal))
  }

  /** Gives an agent that only reads its own copy of the newest main branch, and says at which commit. One that is there already is kept.
   * What Kiln fetched up to `maxAge` ago is new enough. */
  async createReading(repo: string, folder: string, signal?: AbortSignal, maxAge = 60_000): Promise<string> {
    return this.#inTurn(repo, async () => {
      const { commit } = await this.#newestMain(repo, signal, maxAge)
      await this.#addCopy(this.#copyOf(repo), folder, commit, signal)
      return runGit(folder, ['rev-parse', '--verify', 'HEAD'], signal, SAFE_GIT.env)
    })
  }

  /** Merges what is new on the main branch into a task's work. Undefined when nothing is. `base` is what it last had of it. */
  async mergeMain(repo: string, worktree: string, base: string, ours: string, signal?: AbortSignal): Promise<{ commit: string; base: string; branch: string; conflicts: string[] } | undefined> {
    return this.#inTurn(repo, async () => {
      const { branch, commit: theirs } = await this.#newestMain(repo, signal)
      if ((await this.#commitsSince(repo, base, theirs)) === 0) return undefined
      const author = await (this.#author ??= readAuthor())
      return { ...(await mergeInto(this.#copyOf(repo), worktree, { ours, theirs, message: `Merge ${branch}`, author })), base: theirs, branch }
    })
  }

  /** Moves a task to what its pull request has now. Undefined when that is `ours`. Done again after a stop, it gives the same. */
  async takeOver(repo: string, worktree: string, pull: number, ours: string, signal?: AbortSignal): Promise<TakenOver | undefined> {
    return this.#inTurn(repo, async () => {
      const copy = this.#copyOf(repo)
      const { commit: main } = await this.#newestMain(repo, signal)
      const git = (...args: string[]) => runGit(copy, args, signal, SAFE_GIT.env)
      const commit = await this.#fetchPull(copy, pull, signal)
      if (commit === ours) return undefined
      const shared = await git('merge-base', ours, commit).catch(() => signal?.throwIfAborted())
      const base = await git('merge-base', main, commit).catch(() => signal?.throwIfAborted())
      const isRewritten = shared !== ours
      // Without the commits that came in with a merge.
      const range = ['--first-parent', commit, ...(isRewritten ? (base ? [`^${base}`] : []) : [`^${ours}`])]
      const authors = (await git('log', '--format=%an', ...range)).split('\n').filter(Boolean)
      if (existsSync(worktree)) await moveTo(copy, worktree, commit)
      return { commit, base: base || undefined, commits: isRewritten ? undefined : authors.length, by: [...new Set(authors)] }
    })
  }

  /** Puts the worktree at this commit, without anything that isn't committed. True when it was at another one. */
  async reset(repo: string, worktree: string, commit: string): Promise<boolean> {
    return this.#inTurn(repo, async () => {
      const copy = this.#copyOf(repo)
      const before = await moveTo(copy, worktree, commit)
      await clearAll(copy, worktree)
      return before !== commit
    })
  }

  /** What `mergeMain` would find. It changes nothing, and can be up to a minute old. */
  async mainNews(repo: string, base: string, ours: string): Promise<MainNews> {
    const { branch, commit: theirs } = await this.#inTurn(repo, () => this.#newestMain(repo, undefined, 60_000))
    const commits = await this.#commitsSince(repo, base, theirs)
    return { branch, commits, conflicts: commits === 0 ? [] : (await tryMerge(this.#copyOf(repo), ours, theirs)).conflicts }
  }

  /** Commits what a stage changed, in your name. Gives the branch's newest commit. */
  async commit(repo: string, worktree: string, message: string): Promise<string> {
    return commitAll(this.#copyOf(repo), worktree, message, await (this.#author ??= readAuthor()))
  }

  /** The files in a worktree that differ from the commit `since`. */
  async changes(repo: string, worktree: string, since: string): Promise<string[]> {
    return changedFiles(this.#copyOf(repo), worktree, since)
  }

  /** A file as it is in a commit. */
  async fileAt(repo: string, commit: string, name: string): Promise<string> {
    return this.#reader(repo)(['cat-file', 'blob', `${commit}:${name}`])
  }

  /** The files to hand over that aren't at the top of a worktree. */
  async misplaced(repo: string, worktree: string): Promise<string[]> {
    return misplacedFiles(this.#copyOf(repo), worktree)
  }

  /** What happened to the tests between two commits. It never throws, because the work is done by then. */
  async testChanges(repo: string, base: string, commit: string, commands?: string[]): Promise<TestChanges | undefined> {
    try {
      return await testChanges(this.#reader(repo), base, commit, commands)
    } catch (err) {
      return { removed: [], skipped: [], checkFiles: [], problem: err instanceof Error ? err.message : String(err) }
    }
  }

  /** The newest commit of the main branch, to look back from. What Kiln fetched a few minutes ago is new enough. */
  async recentMain(repo: string, signal?: AbortSignal): Promise<string> {
    return (await this.#inTurn(repo, () => this.#newestMain(repo, signal, 5 * 60_000))).commit
  }

  /** Whether a merged change was undone since, up to this commit of the main branch. */
  async lookBack(repo: string, main: string, change: MergedChange, now?: Date): Promise<LookedBack> {
    return findUndone(this.#reader(repo), main, change, now)
  }

  /** Whether Kiln has this commit. */
  async has(repo: string, commit: string): Promise<boolean> {
    return existsSync(this.#copyOf(repo)) && (await this.#reader(repo)(['cat-file', '-e', `${commit}^{commit}`]).then(() => true, () => false))
  }

  /** Finds where a merged task started and what was merged, and keeps both from now on, whatever happens to its branch. */
  async keepPast(repo: string, past: MergedWork, signal?: AbortSignal): Promise<{ start: string; change: { from: string; to: string } }> {
    return this.#inTurn(repo, async () => {
      const copy = this.#copyOf(repo)
      const git = (...args: string[]) => runGit(copy, args, signal, SAFE_GIT.env)
      const find = (...args: string[]) => git(...args).catch(() => signal?.throwIfAborted())
      const isThere = (commit: string) => find('rev-parse', '--verify', '--quiet', `${commit}^{commit}`)
      const main = await this.#newestMain(repo, signal, 5 * 60_000)
      // Merged a moment ago.
      if (past.merged !== undefined && !(await isThere(past.merged))) await this.#newestMain(repo, signal)
      // Someone else can have added a commit right before the merge.
      const to = (await this.#fetchPull(copy, past.pull, signal).catch(() => signal?.throwIfAborted())) || (await isThere(past.last))
      if (!to) throw new Error(`The commits of pull request #${past.pull} are gone, on GitHub and in Kiln's copy of ${repo}`)
      const start = (await isThere(past.base)) && (past.first !== undefined && (await isThere(past.first)) ? await find('merge-base', past.first, past.base) : past.base)
      if (!start) throw new Error(`Commit ${past.base.slice(0, 7)} is gone from ${repo}, so Kiln can't find where the task started`)
      // The main branch right before the merge. A merge in several commits still leaves out all that is not from the pull request.
      const before = (past.merged !== undefined && (await isThere(`${past.merged}^`))) || past.base
      const from = await find('merge-base', before, to)
      if (!from) throw new Error(`Pull request #${past.pull} has no commit in common with ${main.branch}, so Kiln can't tell what it changed`)
      for (const [name, commit] of Object.entries({ start, from, to })) await git('update-ref', `${keptRef(past.task)}/${name}`, commit)
      return { start, change: { from, to } }
    })
  }

  /** Makes a repository in `folder` that has the code up to this commit, and nothing that came later. One that has it already is kept. */
  async copyCode(repo: string, commit: string, folder: string, signal?: AbortSignal): Promise<void> {
    return this.#inTurn(repo, async () => {
      const main = 'refs/heads/main'
      if (existsSync(folder) && (await runGit(folder, ['rev-parse', '--verify', '--quiet', main], signal).catch(() => signal?.throwIfAborted())) === commit) return
      rmSync(folder, { recursive: true, force: true })
      mkdirSync(folder, { recursive: true })
      await runGit(folder, ['init', '--quiet', '--bare', '--initial-branch=main'], signal)
      await runGit(this.#copyOf(repo), [...SAFE_GIT.args, 'push', '--quiet', folder, `${commit}:${main}`], signal, SAFE_GIT.env)
    })
  }

  /** Gives the code of `commit` as a single step from `base`, so that nothing tells in how many steps it was made, or by which stages. */
  async inOneStep(repo: string, base: string, commit: string, message: string, signal?: AbortSignal): Promise<string> {
    return runGit(this.#copyOf(repo), [...SAFE_GIT.args, '-c', 'user.name=Kiln', '-c', 'user.email=kiln@localhost', 'commit-tree', `${commit}^{tree}`, '-p', base, '-m', message], signal, SAFE_GIT.env)
  }

  /** Lets git clean up what `keepPast` kept. */
  async forgetPast(repo: string, task: number): Promise<void> {
    await this.#inTurn(repo, async () => {
      if (!existsSync(this.#copyOf(repo))) return
      for (const name of ['start', 'from', 'to']) await this.#reader(repo)(['update-ref', '-d', `${keptRef(task)}/${name}`])
    })
  }

  /** The files that differ between two commits. */
  async filesBetween(repo: string, base: string, commit: string): Promise<ChangedFile[]> {
    return changedFilesBetween(this.#reader(repo), base, commit)
  }

  /** The lines that a comment on a pull request can be about, by file. */
  async linesShown(repo: string, base: string, commit: string): Promise<Map<string, LineRange[]>> {
    return linesShown(this.#reader(repo), base, commit)
  }

  async diffOf(repo: string, base: string, commit: string, file: ChangedFile): Promise<FileDiff> {
    return diffOf(this.#reader(repo), base, commit, file)
  }

  /** What to put back to try the new tests on the old code, or the result when there is nothing to try. */
  async oldCode(repo: string, base: string, commit: string): Promise<OldCode | NewTests | undefined> {
    return findOldCode(this.#reader(repo), base, commit)
  }

  /** Makes each command run only these test files. Undefined for one where Kiln can't tell how. */
  async narrow(repo: string, commit: string, checks: string[], files: string[]): Promise<(Narrowed | undefined)[]> {
    const git = this.#reader(repo)
    const names = (await git([...SAFE_GIT.args, 'ls-tree', '-r', '-z', '--name-only', commit])).split('\0').filter((name) => path.posix.basename(name) === 'package.json')
    const texts = new Map<string, Promise<string>>()
    const read = async (name: string) => {
      if (!names.includes(name)) return undefined
      if (!texts.has(name)) texts.set(name, git([...SAFE_GIT.args, 'cat-file', 'blob', `${commit}:${name}`]))
      return texts.get(name)
    }
    return Promise.all(checks.map((check) => narrow(check, files, read, names.map((name) => path.posix.dirname(name)))))
  }

  /** Makes a copy of a commit with the code as it was at `base`. One that was cut off is made anew. */
  async createOldCopy(repo: string, folder: string, commit: string, base: string, old: OldCode, signal: AbortSignal): Promise<void> {
    rmSync(folder, { recursive: true, force: true })
    await this.createCopy(repo, folder, commit, signal)
    await putBack((args) => runGit(folder, args, signal, SAFE_GIT.env), base, old)
  }

  /** Call it before an agent starts, in case the one before changed where the worktree belongs. */
  restore(repo: string, worktree: string): void {
    restoreGitFile(this.#copyOf(repo), worktree)
  }

  /** Where the repository comes from, when it isn't simply GitHub. */
  sourceOf(repo: string): string | undefined {
    return this.sources[repo]
  }

  /**
   * Makes a new branch with this commit in the repository at `url`, or moves the one that is at the commit `from`.
   * Throws `PushRefusedError` when the branch is anywhere else. `header` gives access, and no other program's arguments or files ever hold it.
   */
  async push(repo: string, commit: string, branch: string, { url, header }: { url: string; header: string }, signal: AbortSignal, from = ''): Promise<void> {
    const ref = `refs/heads/${branch}`
    const settings = [
      // Your hooks can't stop to ask anything, and your own login must not stand in for Kiln's.
      ['core.hooksPath', '/dev/null'], ['credential.helper', ''], ['http.lowSpeedLimit', '1000'], ['http.lowSpeedTime', '60'],
      // The empty one clears what your settings have.
      [`http.${url}.extraHeader`, ''], [`http.${url}.extraHeader`, header],
    ]
    const before = Number(process.env.GIT_CONFIG_COUNT) || 0
    const env = Object.fromEntries(settings.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${before + index}`, key], [`GIT_CONFIG_VALUE_${before + index}`, value]]))
    // An empty lease means that the branch must not exist yet.
    const args = ['push', '--quiet', '--no-signed', '--no-follow-tags', '--no-recurse-submodules', `--force-with-lease=${ref}:${from}`, url, `${commit}:${ref}`]
    try {
      await runGit(this.#copyOf(repo), args, signal, { ...env, GIT_CONFIG_COUNT: String(before + settings.length), GIT_ASKPASS: '' })
    } catch (err) {
      if (signal.aborted) throw err
      throw new PushRefusedError(err instanceof Error ? err.message : String(err))
    }
  }

  /** Git in Kiln's own copy, with nothing that a repository could make it start. */
  readonly #reader = (repo: string) => (args: string[]) => runGit(this.#copyOf(repo), args, undefined, SAFE_GIT.env)

  readonly #copyOf = (repo: string) => path.join(this.dir, `${repo}.git`)

  /** `findStart` gives the commit to start from. Default: the newest of the main branch. */
  async #create(repo: string, taskId: number, worktree: string, signal?: AbortSignal, findStart?: () => Promise<string>): Promise<Worktree> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((part) => /^\.+$/.test(part))) {
      throw new Error(`"${repo}" isn't a repository name like owner/name`)
    }
    const copy = this.#copyOf(repo)
    const git = (...args: string[]) => runGit(copy, args, signal)
    await this.#cleanUp(copy)
    await this.#fetch(repo, copy, git)

    const start = await (findStart?.() ?? git('rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}'))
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

    if (existsSync(worktree)) return { path: worktree, branch, base: await this.#unused(worktree, start, signal) }
    if (await hasBranch()) throw new Error(`the branch ${branch} already exists in ${copy}. Rename it, then add the task again`)

    mkdirSync(path.dirname(worktree), { recursive: true })
    writeFileSync(unfinished, '')
    await git('worktree', 'prune')
    // The repository's own files could start your hooks and filters here, just as they could when Kiln commits.
    await runGit(copy, [...SAFE_GIT.args, 'worktree', 'add', '--quiet', '-b', branch, worktree, start], signal, SAFE_GIT.env)
    rmSync(unfinished)
    return { path: worktree, branch, base: start }
  }

  async #addCopy(copy: string, folder: string, commit: string, signal?: AbortSignal): Promise<void> {
    await this.#cleanUp(copy)
    // There while git makes it, as for a task's worktree.
    const unfinished = `${folder}.unfinished`
    if (existsSync(unfinished)) rmSync(folder, { recursive: true, force: true })
    if (!existsSync(folder)) {
      mkdirSync(path.dirname(folder), { recursive: true })
      writeFileSync(unfinished, '')
      await runGit(copy, ['worktree', 'prune'], signal)
      await runGit(copy, [...SAFE_GIT.args, 'worktree', 'add', '--quiet', '--detach', folder, commit], signal, SAFE_GIT.env)
      rmSync(unfinished)
    }
    restoreGitFile(copy, folder)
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
    // Agents work in these worktrees and must not push. Kiln pushes with its own command.
    await git('config', 'remote.origin.pushurl', 'disabled://agents-do-not-push')
    await git('fetch', '--quiet', '--prune', 'origin')
    await git('remote', 'set-head', 'origin', '--auto')
    this.#fetched.set(repo, Date.now())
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

export async function runGit(cwd: string, args: string[], signal?: AbortSignal, more: NodeJS.ProcessEnv = {}): Promise<string> {
  // A question from git would wait forever, since nobody is there to answer it.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...more }
  try {
    const { stdout } = await promisify(execFile)('git', ['-C', cwd, ...args], { env, signal, maxBuffer: 1 << 26 })
    return stdout.trim()
  } catch (err) {
    signal?.throwIfAborted()
    const { stderr, message } = err as { stderr?: string; message: string }
    throw new Error(`git ${args[0]} failed: ${stderr?.trim() || message}`)
  }
}
