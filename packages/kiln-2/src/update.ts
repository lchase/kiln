// What a dependency update does to the repository's own checks. The page and the server both use it, so nothing here needs Node.
import { sinceAsked, type CheckResult, type HistoryEntry, type Task } from './task.js'

/** The repository's checks, on the main branch with and without the update. */
export interface UpdateTest {
  /** The update's own commit. */
  commit: string
  /** The commit without the update. */
  main: string
  /** It conflicts with the newest main branch, so it was tested on the older one that it was made for. */
  hasConflicts?: true
  withUpdate: CheckResult[]
  /** Missing when nothing failed with the update. */
  without?: CheckResult[]
}

export interface ComparedCheck {
  /** `failed before`: it fails without the update as well. `unclear`: it couldn't be tried without. */
  verdict: 'passes' | 'broken' | 'failed before' | 'unclear'
  withUpdate: CheckResult
  without?: CheckResult
}

export function compareChecks({ withUpdate, without = [] }: Pick<UpdateTest, 'withUpdate' | 'without'>): ComparedCheck[] {
  const setup = without.find(({ isSetup }) => isSetup)
  return withUpdate.map((result): ComparedCheck => {
    if (result.exitCode === 0) return { verdict: 'passes', withUpdate: result }
    if (result.isSetup) return { verdict: setup ? 'failed before' : 'broken', withUpdate: result, without: setup }
    const other = without.find(({ command, isSetup }) => !isSetup && command === result.command)
    if (!other) return { verdict: 'unclear', withUpdate: result, without: setup }
    return { verdict: other.exitCode === 0 ? 'broken' : 'failed before', withUpdate: result, without: other }
  })
}

/** The newest test of the update. Undefined while there is none for what it is now. */
export function testedIn(history: HistoryEntry[]): UpdateTest | undefined {
  const tested = sinceAsked(history).findLast((entry) => entry.type === 'update.tested')
  return tested?.type === 'update.tested' ? tested.test : undefined
}

/** What came of it, in at most 40 characters and in a sentence. */
export function sumUp(test: UpdateTest): { outcome: string; reason: string } {
  const compared = compareChecks(test)
  const count = (verdict: ComparedCheck['verdict']) => compared.filter((check) => check.verdict === verdict).length
  const [broken, before, unclear] = [count('broken'), count('failed before'), count('unclear')]
  const checks = (number: number) => (number === 1 ? '1 check' : `${number} checks`)
  const also = before > 0 ? ` ${checks(before)} ${before === 1 ? 'fails' : 'fail'} without it too.` : ''
  if (compared.some(({ verdict, withUpdate }) => verdict === 'broken' && withUpdate.isSetup)) return { outcome: 'Breaks the setup', reason: "The repository's setup fails with this update, and works without it. So no check could run." }
  if (broken > 0) return { outcome: `Breaks ${checks(broken)}`, reason: `${checks(broken)} ${broken === 1 ? 'fails' : 'fail'} with this update and ${broken === 1 ? 'passes' : 'pass'} without it.${also}` }
  if (unclear > 0) return { outcome: "Can't tell what it breaks", reason: `${checks(unclear)} ${unclear === 1 ? 'fails' : 'fail'} with this update. Without it, the repository's setup fails, so Kiln can't tell whether the update is the reason.` }
  if (before > 0) return { outcome: 'Breaks nothing new', reason: `What fails with this update fails without it as well: ${compared.some(({ withUpdate }) => withUpdate.isSetup) ? "the repository's setup" : checks(before)}.` }
  return { outcome: 'Checks pass', reason: `All of the repository's checks pass with this update.` }
}

/** What an agent made of an update: merge it, change your own code first, or don't merge it now. */
export const VERDICTS = ['safe', 'fix', 'hold'] as const
export type Verdict = (typeof VERDICTS)[number]
export const VERDICT_LABELS: Record<Verdict, string> = { safe: 'Safe to merge', fix: 'Needs a fix', hold: 'Hold' }

/** One for the whole pull request, however many packages it updates. */
export interface UpdateVerdict {
  verdict: Verdict
  why: string
  packages: UpdatedPackage[]
  /** What to change in your own code. */
  places: { file: string; line: number; change: string }[]
}

export interface UpdatedPackage {
  name: string
  from: string
  to: string
  /** Where its release notes were read. Empty when none were found. */
  notes: string
  /** What in them matters here. */
  changes: string
  /** How your code uses it. */
  use: string
  needsAttention: boolean
}

/** What a stage left as its verdict. Its schema can allow more than Kiln does, so `verdict` can be anything here. */
export function readVerdict(output: unknown): Omit<UpdateVerdict, 'verdict'> & { verdict: string } {
  const { verdict, why, packages, places } = asObject(output)
  return {
    verdict: textOf(verdict),
    why: textOf(why),
    packages: listOf(packages).map(({ name, from, to, notes, changes, use, needsAttention }) => ({
      name: textOf(name), from: textOf(from), to: textOf(to), notes: textOf(notes), changes: textOf(changes), use: textOf(use), needsAttention: needsAttention === true,
    })),
    places: listOf(places).map(({ file, line, change }) => ({ file: textOf(file).replace(/^\.\//, ''), line: Number(line), change: textOf(change) })),
  }
}

const asObject = (value: unknown) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const listOf = (value: unknown) => (Array.isArray(value) ? value.map(asObject) : [])
const textOf = (value: unknown) => (value === undefined || value === null ? '' : String(value).trim())

/** Why this update can't be called safe, whatever an agent finds. Undefined when it can. */
export function whyNotSafe(test: UpdateTest): string | undefined {
  const verdicts = compareChecks(test).map(({ verdict }) => verdict)
  if (verdicts.includes('broken')) return "it breaks one of the repository's checks"
  if (verdicts.includes('unclear')) return "a check fails with it, and nobody can tell whether it is the reason"
  return test.hasConflicts ? 'it conflicts with the branch that it goes into, so nobody has tested what a merge would give' : undefined
}

/** What contradicts itself or the checks in a stage's verdict `name`, in words for its agent. */
export function wrongVerdict(name: string, { verdict, why, packages, places }: ReturnType<typeof readVerdict>, test: UpdateTest | undefined): string[] {
  const unsafe = test && whyNotSafe(test)
  const attention = packages.filter(({ needsAttention }) => needsAttention)
  return [
    ...((VERDICTS as readonly string[]).includes(verdict) ? [] : [`${name}.verdict is "${verdict}". It must be one of: ${VERDICTS.join(', ')}.`]),
    ...(why === '' ? [`${name}.why is empty.`] : []),
    ...(packages.length === 0 ? [`${name}.packages is empty. Name each package that this updates.`] : []),
    ...(verdict === 'safe' && unsafe ? [`${name}.verdict can't be "safe", because ${unsafe}.`] : []),
    ...(verdict === 'safe' && attention.length > 0 ? [`${name}.verdict is "safe", but ${attention.map((each) => each.name).join(', ')} needs attention. Only one of the two can be right.`] : []),
    ...(verdict === 'fix' && attention.length === 0 ? [`${name}.verdict is "fix", but no package needs attention. Mark the ones that the fix is for.`] : []),
    ...(verdict === 'fix' && places.length === 0 ? [`${name}.verdict is "fix", but ${name}.places is empty. Name the places in the code to change, or use "hold".`] : []),
    ...(verdict !== 'fix' && places.length > 0 ? [`${name}.places is only for the verdict "fix".`] : []),
    ...places.filter(({ change }) => change === '').map(({ file, line }) => `${name}.places says nothing about what to change at ${file}:${line}.`),
    ...packages.filter(({ notes, changes }) => notes === '' && changes !== '').map((each) => `${name}.packages says what the release notes of ${each.name} have, but not where they are. If you found none, leave "changes" empty and don't guess.`),
  ]
}

/** The verdict on the update as it is now. Undefined while there is none. */
export function judgedIn(history: HistoryEntry[]): UpdateVerdict | undefined {
  const judged = sinceAsked(history).findLast((entry) => entry.type === 'update.judged')
  return judged?.type === 'update.judged' ? judged.verdict : undefined
}

/** For a coding agent of your own, because Kiln changes nothing here. */
export function fixPrompt({ repo, title, url, pull }: Pick<Task, 'repo' | 'title' | 'url' | 'pull'>, { why, places }: UpdateVerdict, test: UpdateTest | undefined): string {
  const broken = test ? compareChecks(test).filter(({ verdict }) => verdict === 'broken') : []
  return [
    `Pull request #${pull?.number} in ${repo} updates dependencies: ${title.replace(/\s+/g, ' ')}${url ? `\n${url}` : ''}`,
    `Our own code has to change before it can be merged. ${why}`,
    `Start from the code of that pull request, and make these changes:\n\n${places.map(({ file, line, change }) => `- ${file}:${line}: ${change}`).join('\n')}`,
    broken.length > 0 && `These fail with the update and passed before it. They must pass when you are done:\n\n${broken.map(({ withUpdate }) => `- ${withUpdate.command}`).join('\n')}`,
    `The line numbers are those of the pull request's code. Look for other places with the same problem. Don't undo the update, and don't skip or weaken a test.`,
  ].filter(Boolean).join('\n\n')
}
