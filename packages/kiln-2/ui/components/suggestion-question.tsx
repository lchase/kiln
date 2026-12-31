import type { WaitingSuggestion } from '../../src/improvements.js'
import { Answer } from '@/components/improvement'
import { Loading } from '@/components/loading'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useProblem } from '@/lib/api'
import { aboutProblem } from '@/lib/problems-view'
import { Link } from '@/lib/router'
import { costLabel } from '@/lib/task-view'

export const SUGGESTION_ASKS: Record<WaitingSuggestion['asks'], string> = {
  test: 'Test this change to your factory?',
  decide: 'Take over this change to your factory?',
  task: 'Make this a task?',
}

/** A suggestion that needs you, as the Inbox shows it. It stays open once you have decided, to say what became of it. */
export function SuggestionToDecide({ problem: id, now }: { problem: number; now: Date }) {
  const { data, error } = useProblem(id)
  if (!data) {
    return error ? (
      <Alert variant="destructive">
        <AlertTitle>The suggestion couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Loading />
    )
  }
  const { problem, improvement } = data
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-base leading-snug wrap-anywhere">
          <Link href={`/results/problems/${id}`} className="hover:underline">
            {problem.name}
          </Link>
        </CardTitle>
        <CardDescription>
          {aboutProblem(problem, now)}
          {problem.usage && ` · cost ${costLabel(problem.usage)}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {problem.description && <p className="max-w-[80ch] text-sm wrap-anywhere">{problem.description}</p>}
        {improvement ? <Answer key={improvement.improvement.id} details={improvement} now={now} /> : <p className="text-sm">There is no suggestion any more.</p>}
      </CardContent>
    </Card>
  )
}
