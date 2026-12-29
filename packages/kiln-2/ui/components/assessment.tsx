import { ExternalLinkIcon } from 'lucide-react'
import type { TaskDetails } from '../../src/task.js'
import { assessedIn, assessmentLabel, type Assessed } from '../../src/vulnerability.js'
import { Markdown } from '@/components/markdown'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export const AssessmentBadge = ({ found }: { found: Assessed }) => <Badge variant={found.affected ? 'changes' : 'pass'}>{assessmentLabel(found)}</Badge>

/** Whether a reported vulnerability affects the repository, and what shows it. */
export function AssessmentDetails({ found: { why, packages, places, pull } }: { found: Assessed }) {
  return (
    <div className="flex min-w-0 flex-col gap-5 text-sm">
      <Markdown className="text-sm" text={why} />
      {pull && (
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">Already fixed by</h3>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted/50 p-3">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium wrap-anywhere">{pull.title}</span>
              <span className="text-muted-foreground wrap-anywhere">
                #{pull.number} by {pull.by}
              </span>
            </span>
            <Button asChild variant="outline">
              <a href={pull.url} target="_blank" rel="noreferrer">
                <ExternalLinkIcon data-icon="inline-start" aria-hidden /> Open on GitHub
              </a>
            </Button>
          </div>
        </section>
      )}
      {packages.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">{packages.length === 1 ? 'The package' : 'The packages'}</h3>
          <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
            {packages.map(({ name, installed, fixedIn }) => (
              <li key={name} className="flex flex-col gap-1.5 py-2.5">
                <span className="font-medium wrap-anywhere">{name}</span>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                  <dt className="text-muted-foreground">Installed</dt>
                  <dd className="wrap-anywhere">{installed.length === 0 ? 'Not at all' : installed.join(', ')}</dd>
                  <dt className="text-muted-foreground">Fixed in</dt>
                  <dd className="wrap-anywhere">{fixedIn === '' ? 'No version yet' : fixedIn}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </section>
      )}
      {places.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">What shows it in your code</h3>
          <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
            {places.map(({ file, line, shows }, index) => (
              <li key={index} className="flex flex-col gap-1 py-2.5">
                <code className="font-mono text-xs wrap-anywhere">
                  {file}:{line}
                </code>
                <Markdown className="text-sm" text={shows} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** On the task's own page. */
export function AssessmentCard({ details }: { details: TaskDetails }) {
  const found = assessedIn(details.history)
  if (!found) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2>Is your code affected?</h2>
          <AssessmentBadge found={found} />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <AssessmentDetails found={found} />
      </CardContent>
    </Card>
  )
}
