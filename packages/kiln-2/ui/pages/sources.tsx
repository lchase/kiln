import { nameLabel, PROGRESS, type SourceStatus, type StatusUpdatesInfo } from '../../src/task.js'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { useNow, type Loaded } from '@/lib/api'
import { hasProblem, heldLabel, kindLabel, listLabel, soonLabel, whenLabel } from '@/lib/task-view'

export function SourcesPage({ data, error }: Loaded<{ sources: SourceStatus[] }>) {
  return (
    <>
      <PageHeader title="Sources">Where Kiln finds work by itself. It looks about once a minute.</PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The sources couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && <Loading />}
      {data?.sources.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No source is turned on</EmptyTitle>
            <EmptyDescription>
              To take in GitHub issues with a label of yours, add an automation to your factory, or add this to config.json in the Kiln home folder, then restart Kiln:
              <code className="mt-2 block font-mono">{'"sources": { "github": { "label": "your-label" } }'}</code>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {data?.sources.map((source, index, all) => (
        <SourceCard key={`${source.name}/${source.automation?.name ?? ''}`} source={source} isFirst={all.findIndex(({ name }) => name === source.name) === index} />
      ))}
    </>
  )
}

/** `isFirst` is false for another kind of work from the same source, where the status sent back is the same. */
function SourceCard({ source, isFirst }: { source: SourceStatus; isFirst: boolean }) {
  const now = useNow(60_000)
  const { automation, ready, checkedAt, down, retryAt, problems, held, skipped, addedToday, newTasksPerDay, nextAt, updates } = source
  return (
    <Card>
      <CardHeader>
        <CardTitle>{kindLabel(source)}</CardTitle>
        <CardDescription>
          {ready}.{automation && ` Tasks begin at ${automation.stage ? `the stage “${nameLabel(automation.stage)}”` : 'the first stage'}.`} Added {addedToday} of at most {newTasksPerDay} in the last 24 hours.
          {checkedAt && ` Last looked at ${whenLabel(checkedAt, now)}.`}
        </CardDescription>
        <CardAction>
          <Status source={source} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {down && (
          <Alert variant="destructive">
            <AlertTitle>Kiln can't take in work from here now</AlertTitle>
            <AlertDescription>
              {down} {retryAt ? `Kiln tries again at ${whenLabel(retryAt, now)}.` : 'Kiln tries again every minute.'}
            </AlertDescription>
          </Alert>
        )}
        {problems.length > 0 && (
          <Alert variant="destructive">
            <AlertTitle>Some of it couldn't be read</AlertTitle>
            <AlertDescription>
              {problems.map((problem) => (
                <p key={problem}>{problem}</p>
              ))}
            </AlertDescription>
          </Alert>
        )}
        {held > 0 && (
          <Alert variant="changes">
            <AlertTitle>{heldLabel(held)}</AlertTitle>
            <AlertDescription>
              Kiln adds at most {newTasksPerDay} from here in any 24 hours, and takes the oldest first.{nextAt && ` The next one can come in ${soonLabel(nextAt, now)}.`} Change newTasksPerDay in {automation ? `automations/${automation.name}/automation.md` : 'config.json'} to allow more.
            </AlertDescription>
          </Alert>
        )}
        <section className="flex flex-col gap-3 text-sm">
          <h2 className="text-base font-semibold">Skipped</h2>
          {skipped.length === 0 && <p className="text-muted-foreground">Nothing that is ready was skipped.</p>}
          <ul className="flex flex-col gap-3">
            {skipped.map(({ key, title, url, reason }) => (
              <li key={key} className="flex flex-col wrap-anywhere">
                <span>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-4">
                      {title}
                    </a>
                  ) : (
                    <span className="font-semibold">{title}</span>
                  )}{' '}
                  <span className="text-muted-foreground">{key}</span>
                </span>
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </section>
        {isFirst && <Updates updates={updates} />}
      </CardContent>
    </Card>
  )
}

/** What Kiln tells the source about its tasks. */
function Updates({ updates }: { updates?: StatusUpdatesInfo }) {
  const missing = updates ? PROGRESS.filter((progress) => !updates.supported.includes(progress)) : []
  return (
    <section className="flex flex-col gap-3 text-sm">
      <h2 className="text-base font-semibold">Status sent back</h2>
      {!updates && <p className="text-muted-foreground">Turned off. Kiln only reads from here.</p>}
      {updates && (
        <p>
          Statuses that Kiln shows on the item itself: {listLabel(updates.supported)}.
          {missing.length > 0 && ` It doesn't show ${listLabel(missing)}.`}
        </p>
      )}
      {updates && (updates.down || updates.problems.length > 0) && (
        <Alert variant="destructive">
          <AlertTitle>{updates.unsent === 1 ? "1 task's status isn't sent yet" : `The status of ${updates.unsent} tasks isn't sent yet`}</AlertTitle>
          <AlertDescription>
            {updates.down && <p>{updates.down}</p>}
            {updates.problems.map((problem) => (
              <p key={problem}>{problem}</p>
            ))}
            <p>Your tasks carry on, and Kiln keeps trying.</p>
          </AlertDescription>
        </Alert>
      )}
    </section>
  )
}

function Status({ source }: { source: SourceStatus }) {
  const { automation, checkedAt, down } = source
  if (automation?.enabled === false) return <Badge variant="outline">Turned off</Badge>
  if (!checkedAt) return <Badge variant="outline">Looking for the first time</Badge>
  if (down) return <Badge variant="destructive">Not working</Badge>
  if (hasProblem(source)) return <Badge variant="destructive">Partly working</Badge>
  return <Badge variant="pass">Working</Badge>
}
