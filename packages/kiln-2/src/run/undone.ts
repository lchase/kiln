import type { Undone } from '../task.js'
import { SAFE_GIT } from './commit.js'
import { changedFilesBetween, diffOf } from './diff.js'

type Git = (args: string[]) => Promise<string>

/** How long after a merge Kiln looks whether it was undone. */
export const LOOK_BACK_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
/** Shorter lines, such as `return x`, are in most files. */
const MIN_LINE = 8
/** With fewer lines than this, one that is gone says nothing. */
const MIN_LINES = 3
/** Tools write these, and any update of a package changes them. */
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|go\.sum|[\w.-]*[.-]lock(b|\.\w+)?)$/

export interface MergedChange {
  repo: string
  pull: number
  /** The commit on the main branch, and when Kiln saw that it was merged. */
  commit?: string
  at: string
  /** The task's own work: from where it left the main branch to its last commit. */
  range?: [string, string]
}

export interface LookedBack {
  undone?: Undone
  /** Nothing that happens from now on counts. */
  isFinal: boolean
}

/** Whether the change was undone within the time that counts. `main` is the newest commit of the main branch. */
export async function findUndone(git: Git, main: string, change: MergedChange, now = new Date()): Promise<LookedBack> {
  const { commit, at, range } = change
  const isThere = commit !== undefined && (await git(['merge-base', '--is-ancestor', commit, main]).then(() => true, () => false))
  const merged = Date.parse(isThere ? await git([...SAFE_GIT.args, 'show', '--no-patch', '--format=%cI', commit]) : at)
  const deadline = new Date(merged + LOOK_BACK_DAYS * DAY_MS)
  const isFinal = now > deadline
  const later = await commitsAfter(git, isThere ? [`${commit}..${main}`] : [`--since=${new Date(merged).toISOString()}`, main])
  const revert = findRevert(later.filter((one) => Date.parse(one.at) <= deadline.getTime()), { hashes: commit ? [commit] : [], pulls: [change.pull] }, change.repo)
  if (revert) return { undone: { how: 'reverted', commit: revert.hash, by: revert.by, at: revert.at }, isFinal }
  if (!isFinal || !isThere || !range) return { isFinal }
  // As it was then, so a look much later finds the same.
  const then = (await git(['rev-list', '--first-parent', '--max-count=1', `--before=${deadline.toISOString()}`, `${commit}..${main}`])) || commit
  return { ...((await isMostlyGone(git, range, commit, then)) ? { undone: { how: 'rewritten' } } : {}), isFinal }
}

interface Commit {
  hash: string
  at: string
  by: string
  message: string
}

/** Newest first. */
async function commitsAfter(git: Git, range: string[]): Promise<Commit[]> {
  const text = await git([...SAFE_GIT.args, 'log', '--topo-order', '-z', '--format=%H%n%cI%n%an%n%B', ...range, '--'])
  return text.split('\0').filter(Boolean).map((entry) => {
    const [hash = '', at = '', by = '', ...message] = entry.split('\n')
    return { hash, at, by, message: message.join('\n') }
  })
}

/** What a revert can name a change by. */
interface Names {
  hashes: string[]
  pulls: number[]
}

/** The commit that reverted it, unless that one was reverted too. `commits` came after it, newest first. */
function findRevert(commits: Commit[], names: Names, repo: string): Commit | undefined {
  return commits.find((commit, index) => reverts(commit, names, repo) && !findRevert(commits.slice(0, index), namesOf(commit, commits.slice(0, index)), repo))
}

/** Git writes the commit into the message, and GitHub's button the pull request. */
function reverts({ message }: Commit, { hashes, pulls }: Names, repo: string): boolean {
  const commits = [...message.matchAll(/^This reverts commit ([0-9a-f]{7,40})\b/gim)].map(([, hash]) => hash!.toLowerCase())
  if (commits.some((short) => hashes.some((hash) => hash.startsWith(short)))) return true
  return [...message.matchAll(/^Reverts (?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+)?(?:#|\/pull\/)(\d+)\b/gim)].some(([, other, number]) => (other === undefined || other.toLowerCase() === repo.toLowerCase()) && pulls.includes(Number(number)))
}

/** `newer` has the merge of its pull request, when it has one of its own. */
function namesOf({ hash, message }: Commit, newer: Commit[]): Names {
  const subject = message.split('\n')[0]!
  const merges = newer.filter((other) => /^Merge pull request #\d+/.test(other.message) && other.message.split('\n').slice(1).includes(subject))
  return {
    hashes: [hash, ...merges.map((merge) => merge.hash)],
    pulls: [/\(#(\d+)\)$/.exec(subject)?.[1], ...merges.map((merge) => /#(\d+)/.exec(merge.message)?.[1])].flatMap((number) => (number ? [Number(number)] : [])),
  }
}

/**
 * Whether most of the lines that the change added are nowhere any more. Only letters and digits count, over the ends of lines, so
 * a line that was formatted in another way is still there. One in another file is too, because files get moved and split.
 */
async function isMostlyGone(git: Git, [base, last]: [string, string], merged: string, then: string): Promise<boolean> {
  const read = (commit: string, name: string) => git(['cat-file', 'blob', `${commit}:${name}`]).then(essence, () => '')
  const files = (await changedFilesBetween(git, base, last)).filter(({ name, status, isBinary }) => status !== 'deleted' && !isBinary && !LOCK_FILE.test(name))
  const added = new Set<string>()
  for (const file of files) {
    const { text } = await diffOf(git, base, last, file)
    const inMain = await read(merged, file.name)
    for (const line of text.split('\n')) {
      const own = line.startsWith('+') ? essence(line) : ''
      // What somebody still changed before the merge was never on the main branch.
      if (own.length >= MIN_LINE && inMain.includes(own)) added.add(own)
    }
  }
  if (added.size < MIN_LINES) return false

  const missing = new Set(added)
  const isGone = () => missing.size > added.size / 2
  const look = async (name: string) => {
    const text = await read(then, name)
    for (const line of missing) if (text.includes(line)) missing.delete(line)
  }
  for (const { name } of files) await look(name)
  if (!isGone()) return false
  const others = (await git([...SAFE_GIT.args, 'diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', merged, then, '--'])).split('\0')
  for (const name of others) {
    if (name === '' || files.some((file) => file.name === name)) continue
    await look(name)
    if (!isGone()) return false
  }
  return true
}

const essence = (text: string) => text.replace(/[^\p{L}\p{N}_]+/gu, '')
