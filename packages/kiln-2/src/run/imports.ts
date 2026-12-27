import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { FindImport, ImportSource } from '../factory/skills.js'
import { SAFE_GIT } from './commit.js'
import { runGit } from './repos.js'

/** How long to wait before fetching again what couldn't be fetched. */
const TRY_AGAIN_MS = 60_000

/** Kiln's copies of the commits that factories take skills from. A commit never changes, so each is fetched once. */
export class Imports {
  readonly #fetching = new Map<string, Promise<void>>()
  readonly #failed = new Map<string, { problem: string; at: number }>()

  constructor(
    private readonly dir: string,
    /** Where to fetch a repository from: a URL or a folder. Default: GitHub. */
    private readonly sources: Record<string, string> = {},
  ) {}

  /** The files of a commit. Starts to fetch them when they aren't here yet. */
  readonly find: FindImport = (source) => {
    const dir = path.join(this.dir, source.repo, source.commit)
    if (existsSync(dir)) return { dir }
    const failed = this.#failed.get(dir)
    if (!this.#fetching.has(dir) && (!failed || Date.now() - failed.at > TRY_AGAIN_MS)) this.#start(source, dir)
    return { problem: failed?.problem ?? `Kiln is still fetching ${source.repo}. Try again in a moment` }
  }

  /** Waits until nothing is being fetched. True when something was. Never throws, because `find` tells what went wrong. */
  async settled(): Promise<boolean> {
    const fetching = [...this.#fetching.values()]
    await Promise.all(fetching)
    return fetching.length > 0
  }

  #start(source: ImportSource, dir: string): void {
    const fetching = this.#fetch(source, dir)
      .then(
        () => void this.#failed.delete(dir),
        (err: unknown) => void this.#failed.set(dir, { problem: `can't be fetched: ${err instanceof Error ? err.message : String(err)}`, at: Date.now() }),
      )
      .finally(() => this.#fetching.delete(dir))
    this.#fetching.set(dir, fetching)
  }

  async #fetch({ repo, commit }: ImportSource, dir: string): Promise<void> {
    mkdirSync(path.dirname(dir), { recursive: true })
    const temp = mkdtempSync(path.join(path.dirname(dir), '.new-'))
    const git = (...args: string[]) => runGit(temp, [...SAFE_GIT.args, ...args], undefined, SAFE_GIT.env)
    try {
      await git('init', '--quiet')
      // Not with the safe settings, because a private repository needs your login.
      await runGit(temp, ['fetch', '--quiet', '--depth=1', '--no-tags', this.sources[repo] ?? `https://github.com/${repo}.git`, commit])
      await git('checkout', '--quiet', '--detach', 'FETCH_HEAD')
      const got = await git('rev-parse', '--verify', 'HEAD')
      if (got !== commit) throw new Error(`${commit} isn't a commit of ${repo}`)
      rmSync(path.join(temp, '.git'), { recursive: true })
      renameSync(temp, dir)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
}
