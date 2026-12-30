import { checkLabel, checksOf, newTestsLabel, testChangesOf, type CheckResult, type HistoryEntry, type NewTests, type PullRequestCheck, type CurrentCheck, type TestChanges, type TestLine } from '../../src/task.js'
import type { ReactNode } from 'react'
import { LoaderCircleIcon } from 'lucide-react'
import { Fold } from '@/components/fold'
import { Printed } from '@/components/printed'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { durationLabel, currentCheckLabel } from '@/lib/task-view'

/** The command that checks the task right now, so that a long one doesn't look like nothing is happening. */
export function CheckInProgress({ check, now }: { check: CurrentCheck; now: Date }) {
  return (
    <section aria-label="Checks that are running" className="flex gap-3 text-sm">
      <LoaderCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 animate-spin text-live motion-reduce:animate-none" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-semibold">{currentCheckLabel(check)}</span>
          <code className="font-mono text-xs wrap-anywhere">{check.command}</code>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">{durationLabel(now.getTime() - Date.parse(check.startedAt))}</span>
        </p>
        {check.onOldCode && <p className="text-muted-foreground">The checks have passed. Now Kiln looks whether the new tests fail without the change, as they should.</p>}
        {check.update === 'without' && <p className="text-muted-foreground">Something failed with the update. Now Kiln looks whether it fails without the update too.</p>}
      </div>
    </section>
  )
}

/** How the repository's own commands went. The output of those that failed is open. */
export function CheckList({ results }: { results: CheckResult[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {results.map((result) => (
        <li key={result.command} className="min-w-0">
          <Fold
            isFramed
            startsOpen={result.exitCode !== 0}
            title={
              <>
                <code className="font-mono text-xs">{result.command}</code>
                <Badge variant={result.exitCode === 0 ? 'pass' : 'destructive'}>{checkLabel(result)}</Badge>
              </>
            }
          >
            <Printed text={result.output} className="rounded-t-none border-t" />
          </Fold>
        </li>
      ))}
    </ul>
  )
}

const TITLES: Record<NewTests['result'], string> = {
  proven: 'The new tests check this change',
  unproven: "The new tests don't check this change",
  none: 'No new tests',
  only_tests: 'Only tests changed',
  unknown: 'New tests not tried on the old code',
}

/** Whether the tests that the task added fail without its code, as they should. */
export function NewTestsResult({ newTests }: { newTests: NewTests }) {
  const { result, results = [] } = newTests
  return (
    <Alert variant={result === 'proven' || result === 'only_tests' ? 'default' : 'changes'}>
      <AlertTitle>{TITLES[result]}</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p className="wrap-anywhere">{newTestsLabel(newTests)}</p>
        {results.map(({ command, output, exitCode }) => (
          <Fold
            key={command}
            title={
              <span>
                <code className="font-mono text-xs">{command}</code> without this change: {checkLabel({ command, output, exitCode })}
              </span>
            }
          >
            <Printed text={output} className="mt-2" />
          </Fold>
        ))}
      </AlertDescription>
    </Alert>
  )
}

/** GitHub's checks that failed, each with its link and what Kiln found out about it. */
export function FailedChecks({ checks }: { checks: PullRequestCheck[] }) {
  const failed = checks.filter(({ result }) => result === 'failed')
  return (
    <ul className="flex w-full flex-col gap-2 text-sm">
      {failed.map(({ name, url, log, problem, alsoOnMain }) => (
        <li key={`${name} ${url}`} className="flex min-w-0 flex-col items-start gap-1 text-foreground">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold wrap-anywhere">{name}</span>
            {alsoOnMain && <Badge variant="outline">Fails on the main branch too</Badge>}
            {url && (
              <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                Open the check
              </a>
            )}
          </span>
          {problem && <span className="text-muted-foreground wrap-anywhere">{problem}</span>}
          {log !== undefined && (
            <Fold title="The end of its log">
              <Printed text={log} fromEnd className="mt-2" />
            </Fold>
          )}
        </li>
      ))}
    </ul>
  )
}

/** For an approval: whether Kiln itself saw the newest change pass. Shows nothing while nothing has changed. */
export function ChecksForApproval({ history }: { history: HistoryEntry[] }) {
  const changes = testChangesOf(history)
  return (
    <>
      <ChecksThatRan history={history} />
      {changes && <ChangedTests changes={changes} />}
    </>
  )
}

/** Tests that were removed, changed or switched off, and files that decide what is checked. A pass can be due to these. */
export function ChangedTests({ changes, what = 'This change' }: { changes: TestChanges; what?: string }) {
  if (changes.problem) {
    return (
      <Alert variant="changes">
        <AlertTitle>Tests not looked at</AlertTitle>
        <AlertDescription className="wrap-anywhere">Kiln couldn't find out whether {what.charAt(0).toLowerCase() + what.slice(1)} removed or skipped tests: {changes.problem}</AlertDescription>
      </Alert>
    )
  }
  return (
    <Alert variant="changes">
      <AlertTitle>{what} touches how it is tested</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <p>It can be fair, but look at these before you trust a pass.</p>
        <Places title="Test lines that were removed or changed" count={changes.removed.length}>
          {changes.removed.map(showLine)}
        </Places>
        <Places title="Tests that are skipped now" count={changes.skipped.length}>
          {changes.skipped.map(showLine)}
        </Places>
        <Places title="Changed files that decide what is checked" count={changes.checkFiles.length}>
          {changes.checkFiles.map((file) => (
            <li key={file}>{file}</li>
          ))}
        </Places>
        {changes.isCut && <p>There are more. The pull request's diff has them all.</p>}
      </AlertDescription>
    </Alert>
  )
}

const showLine = ({ file, line, text }: TestLine) => (
  <li key={`${file}:${line}`}>
    <span className="text-muted-foreground">
      {file}
      {line !== undefined && `:${line}`}
    </span>{' '}
    {text}
  </li>
)

function Places({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (count === 0) return null
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <h4 className="font-semibold text-foreground">{title}</h4>
      <ul className="flex max-h-60 flex-col gap-1 overflow-auto font-mono text-xs wrap-anywhere text-foreground" tabIndex={0}>
        {children}
      </ul>
    </div>
  )
}

function ChecksThatRan({ history }: { history: HistoryEntry[] }) {
  const checks = checksOf(history)
  if (!checks) return null
  if (!checks.results) {
    return (
      <Alert variant="changes">
        <AlertTitle>Unchecked</AlertTitle>
        <AlertDescription>Kiln ran no checks on this change. To have it run some, name the commands under x-kiln.checks for this repository in factory.yaml.</AlertDescription>
      </Alert>
    )
  }
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-base font-semibold">Checks that Kiln ran</h3>
      <CheckList results={checks.results} />
      {checks.newTests && <NewTestsResult newTests={checks.newTests} />}
    </section>
  )
}
