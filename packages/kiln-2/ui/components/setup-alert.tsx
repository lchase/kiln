import type { SetupProblem } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'

/** Why no task starts on this computer, and what to do about it. */
export function SetupAlert({ problems }: { problems: SetupProblem[] }) {
  if (problems.length === 0) return null
  return (
    <Alert variant="destructive">
      <AlertTitle>Kiln starts no tasks, because agents can't run in the sandbox</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        {problems.map(({ problem, fix }) => (
          <div key={problem} className="flex min-w-0 flex-col gap-2">
            <p>{problem}</p>
            {fix && <pre className="rounded-md bg-muted p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-foreground">{fix}</pre>}
          </div>
        ))}
        <p>Kiln looks again every minute.</p>
      </AlertDescription>
    </Alert>
  )
}
