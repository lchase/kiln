import { type Answers, type GitHubApi, orNone, RefusedError } from '../github.js'
import type { PullRequestCheck } from '../task.js'
import { endOf } from './visit.js'

/** The parts of GitHub's answers that Kiln uses. */
interface CheckRun {
  id: number
  name: string
  status: string
  conclusion: string | null
  html_url: string | null
  app?: { slug?: string } | null
  output?: { title: string | null; summary: string | null; text: string | null; annotations_count: number } | null
}
interface CommitStatus {
  context: string
  state: string
  description?: string | null
  target_url: string | null
}
interface Annotation {
  path: string
  start_line: number
  message: string | null
}

/** One check, with what is needed to find out why it failed. */
export interface FoundCheck {
  /** Undefined while it runs. */
  result?: PullRequestCheck['result']
  name: string
  url?: string
  run?: CheckRun
  description?: string
}

const RESULTS: Record<string, PullRequestCheck['result'] | undefined> = { success: 'passed', neutral: 'skipped', skipped: 'skipped' }
/** Ends that no change to the code brings about, in words. */
const NOT_THE_CODE: Record<string, string | undefined> = {
  cancelled: 'It was cancelled.',
  action_required: 'It waits for someone to do something on GitHub.',
  stale: 'GitHub gave up on it, because it took too long to end.',
  startup_failure: "It couldn't be started.",
}

/** How far back Kiln looks on the main branch for a check that has ended. */
const MAIN_COMMITS = 5
/** How much of a log to read. What a job does after its error can be long too. */
const LOG_END = 1_000_000
/** What is kept of it, for one check and for all together. */
const MAX_LINES = 200
const MAX_LENGTH = 12_000
const MAX_TOGETHER = 60_000
const MAX_ANNOTATIONS = 50

/** All of GitHub's checks and commit statuses on a commit, by name. */
export async function findChecks(github: GitHubApi, repo: string, commit: string, signal: AbortSignal, known?: Answers): Promise<FoundCheck[]> {
  const runs: CheckRun[] = []
  for (let page = 1; ; page++) {
    const answer = await github.ask<{ total_count: number; check_runs: CheckRun[] }>(`/repos/${repo}/commits/${commit}/check-runs?per_page=100&page=${page}`, signal, { known })
    runs.push(...answer.check_runs)
    if (answer.check_runs.length === 0 || runs.length >= answer.total_count) break
  }
  const { statuses } = await github.ask<{ statuses: CommitStatus[] }>(`/repos/${repo}/commits/${commit}/status?per_page=100`, signal, { known })
  return [
    ...runs.map((run): FoundCheck => ({ name: run.name, url: run.html_url ?? undefined, run, result: run.status === 'completed' ? (RESULTS[run.conclusion ?? ''] ?? 'failed') : undefined })),
    ...statuses.map(({ context: name, state, target_url: url, description }): FoundCheck => ({
      name, url: url ?? undefined, description: description ?? undefined, result: state === 'pending' ? undefined : state === 'success' ? 'passed' : 'failed',
    })),
  ].sort((a, b) => a.name.localeCompare(b.name))
}

/** The checks as the history keeps them. For those that failed, says whether they fail on `main` too, or else why they failed. */
export async function lookIntoFailures(github: GitHubApi, repo: string, checks: FoundCheck[], main: string, signal: AbortSignal): Promise<PullRequestCheck[]> {
  const failed = checks.filter(({ result }) => result === 'failed')
  const onMain = failed.length > 0 ? await failingOnMain(github, repo, failed.map(({ name }) => name), main, signal) : new Set<string>()
  const length = Math.min(MAX_LENGTH, Math.floor(MAX_TOGETHER / Math.max(1, failed.filter(({ name }) => !onMain.has(name)).length)))
  const all: PullRequestCheck[] = []
  for (const check of checks) {
    if (check.result === undefined) continue
    const { name, result, url } = check
    if (result !== 'failed') all.push({ name, result, url })
    else if (onMain.has(name)) all.push({ name, result, url, alsoOnMain: true })
    else all.push({ name, result, url, ...(await whyItFailed(github, repo, check, length, signal)) })
  }
  return all
}

/** Which of these checks failed on the main branch, the last time that they ended there. */
async function failingOnMain(github: GitHubApi, repo: string, names: string[], main: string, signal: AbortSignal): Promise<Set<string>> {
  const failing = new Set<string>()
  const open = new Set(names)
  const commits = await github.ask<{ sha: string }[]>(`/repos/${repo}/commits?sha=${encodeURIComponent(main)}&per_page=${MAIN_COMMITS}`, signal)
  for (const { sha } of commits) {
    if (open.size === 0) break
    const found = await findChecks(github, repo, sha, signal)
    for (const name of [...open]) {
      const ended = found.filter((check) => check.name === name && (check.result === 'passed' || check.result === 'failed'))
      if (ended.length === 0) continue
      open.delete(name)
      if (ended.every(({ result }) => result === 'failed')) failing.add(name)
    }
  }
  return failing
}

async function whyItFailed(github: GitHubApi, repo: string, { run, description }: FoundCheck, length: number, signal: AbortSignal): Promise<Pick<PullRequestCheck, 'log' | 'problem'>> {
  const other = run?.conclusion ? NOT_THE_CODE[run.conclusion] : undefined
  if (other) return { problem: other }
  if (!run) return { problem: `It gives GitHub no log.${description ? ` It only says: ${description}` : ''}` }
  try {
    // A job of GitHub Actions has the same number as its check.
    const text = run.app?.slug === 'github-actions' ? readJobLog(await github.askEnd(`/repos/${repo}/actions/jobs/${run.id}/logs`, signal, LOG_END)) : await readReport(github, repo, run, signal)
    const log = endOf(text, MAX_LINES, length)
    return log.trim() ? { log } : { problem: 'It gives GitHub no log.' }
  } catch (err) {
    if (!(err instanceof RefusedError)) throw err
    const hint = err.status === 403 ? ' Your GitHub token may not read the logs of GitHub Actions.' : err.status === 410 || err.status === 404 ? ' The log may have been deleted.' : ''
    return { problem: `Its log can't be read. ${err.message.replace(/\.$/, '')}.${hint}` }
  }
}

/** The log of a job up to the error that ended it, without times and colors. */
export function readJobLog(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\u001b\[[\d;]*[A-Za-z]/g, ''))
  // After it only comes the cleaning up, and steps that run in any case.
  const exit = lines.findLastIndex((line) => /^##\[error\].*exit code/i.test(line))
  const end = exit === -1 ? lines.findLastIndex((line) => line.startsWith('##[error]')) : exit
  return (end === -1 ? lines : lines.slice(0, end + 1)).map((line) => line.replace(/^##\[(\w+)\]/, '[$1] ').trimEnd()).join('\n')
}

/** What a check of another app wrote, such as a code scanner. */
async function readReport(github: GitHubApi, repo: string, { id, output }: CheckRun, signal: AbortSignal): Promise<string> {
  const count = output?.annotations_count ?? 0
  const notes = count > 0 ? ((await orNone(github.ask<Annotation[]>(`/repos/${repo}/check-runs/${id}/annotations?per_page=${MAX_ANNOTATIONS}`, signal))) ?? []) : []
  const more = count > notes.length ? [`and ${count - notes.length} more`] : []
  return [output?.title, output?.summary, output?.text, ...notes.map(({ path, start_line: line, message }) => `${path}:${line}: ${message ?? ''}`), ...more].filter(Boolean).join('\n')
}
