import { checkLabel, checksOf, newTestsLabel, testChangesOf, type CheckResult, type HistoryEntry, type NewTests, type TestLine } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'

/** How the repository's own commands went. The output of those that failed is open. */
export function CheckList({ results }: { results: CheckResult[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {results.map((result) => (
        <li key={result.command} className="min-w-0">
          <details open={result.exitCode !== 0} className="rounded-md border px-3 py-2 text-sm">
            <summary className="cursor-pointer">
              <code className="font-mono text-xs wrap-anywhere">{result.command}</code>{' '}
              <Badge variant={result.exitCode === 0 ? 'pass' : 'destructive'}>{checkLabel(result)}</Badge>
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto font-mono text-xs wrap-anywhere whitespace-pre-wrap" tabIndex={0}>
              {result.output || 'It printed nothing.'}
            </pre>
          </details>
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
          <details key={command} className="w-full min-w-0">
            <summary className="cursor-pointer wrap-anywhere">
              <code className="font-mono text-xs">{command}</code> without this change: {checkLabel({ command, output, exitCode })}
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto font-mono text-xs wrap-anywhere whitespace-pre-wrap text-foreground" tabIndex={0}>
              {output || 'It printed nothing.'}
            </pre>
          </details>
        ))}
      </AlertDescription>
    </Alert>
  )
}

/** For an approval: whether Kiln itself saw the newest change pass. Shows nothing while nothing has changed. */
export function ChecksForApproval({ history }: { history: HistoryEntry[] }) {
  return (
    <>
      <ChecksThatRan history={history} />
      <ChangedTests history={history} />
    </>
  )
}

/** Tests that were removed, changed or switched off, and files that decide what is checked. A pass can be due to these. */
function ChangedTests({ history }: { history: HistoryEntry[] }) {
  const changes = testChangesOf(history)
  if (!changes) return null
  if (changes.problem) {
    return (
      <Alert variant="changes">
        <AlertTitle>Tests not looked at</AlertTitle>
        <AlertDescription className="wrap-anywhere">Kiln couldn't find out whether this change removed or skipped tests: {changes.problem}</AlertDescription>
      </Alert>
    )
  }
  return (
    <Alert variant="changes">
      <AlertTitle>This change touches how it is tested</AlertTitle>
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
      <h3 className="text-sm font-semibold">Checks that Kiln ran</h3>
      <CheckList results={checks.results} />
      {checks.newTests && <NewTestsResult newTests={checks.newTests} />}
    </section>
  )
}
