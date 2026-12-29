// What a dependency update does to the repository's own checks. The page and the server both use it, so nothing here needs Node.
import { sinceAsked, type CheckResult, type HistoryEntry } from './task.js'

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
