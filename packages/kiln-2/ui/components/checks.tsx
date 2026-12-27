import { checkLabel, checksOf, type CheckResult, type HistoryEntry } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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

/** For an approval: whether Kiln itself saw the newest change pass. Shows nothing while nothing has changed. */
export function ChecksForApproval({ history }: { history: HistoryEntry[] }) {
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
    </section>
  )
}
