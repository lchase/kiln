import type { TaskDetails } from '../../src/task.js'
import { decidedIn, issuesOf } from '../../src/grouped.js'
import { Markdown } from '@/components/markdown'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { pullRequestLabel } from '@/lib/task-view'

/** Each issue of a task, with what was decided about it and the pull request that handles it. */
export function IssueList({ details: { task, history } }: { details: Pick<TaskDetails, 'task' | 'history'> }) {
  return (
    <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3 text-sm">
      {issuesOf(task, history).map(({ name, title, url, decision }) => (
        <li key={name} className="flex min-w-0 flex-col gap-1.5 py-2.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium wrap-anywhere">{title}</span>
            {decision && <Badge variant={decision.worth ? 'live' : 'outline'}>{decision.worth ? 'Worth a change' : 'Not worth a change'}</Badge>}
          </span>
          <span className="flex flex-wrap gap-x-3 text-muted-foreground">
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" className="wrap-anywhere underline underline-offset-4">
                {name}
              </a>
            ) : (
              <span className="wrap-anywhere">{name}</span>
            )}
            {task.pullRequest && decision?.worth !== false && (
              <span>
                handled in{' '}
                <a href={task.pullRequest} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                  {pullRequestLabel(task.pullRequest)}
                </a>
              </span>
            )}
          </span>
          {decision && <Markdown className="text-sm" text={decision.why} />}
        </li>
      ))}
    </ul>
  )
}

/** On the task's own page, for several issues or once there are decisions. */
export function IssuesCard({ details }: { details: TaskDetails }) {
  const { others } = details.task
  const decided = decidedIn(details.history)
  if (!others && !decided) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{others ? `${others.length + 1} issues` : 'The issue'}</h2>
        </CardTitle>
        {others && <CardDescription>They name the same rule, so one pull request handles them. An issue that isn't worth a change stays open.</CardDescription>}
      </CardHeader>
      <CardContent>
        <IssueList details={details} />
      </CardContent>
    </Card>
  )
}
