import { useState } from 'react'
import { PauseIcon, PlayIcon, ZapIcon } from 'lucide-react'
import { kindKey, nameLabel, PROGRESS, SCHEDULE, type SkippedItem, type SourceStatus, type StatusUpdatesInfo } from '../../src/task.js'
import { LimitBar } from '@/components/limit-bar'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { pauseKind, runNow, useNow, type Loaded } from '@/lib/api'
import { Link } from '@/lib/router'
import { wayHref } from '@/lib/workflow-view'
import { dueLabel, hasProblem, itemsLabel, kindHref, kindLabel, limitLabel, listLabel, readsPulls, resetLabel, whenLabel } from '@/lib/task-view'

export function AutomationsPage({ data, error }: Loaded<{ sources: SourceStatus[] }>) {
  // What is sent back is the same for all kinds of work from one source.
  const sending = data?.sources.filter(({ name }, index, all) => !readsPulls(name) && name !== SCHEDULE && all.findIndex((other) => other.name === name) === index) ?? []
  return (
    <>
      <PageHeader title="Automations">The work that Kiln finds by itself, or starts at set times. It looks about once a minute.</PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The automations couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && <Loading />}
      {data?.sources.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>Kiln doesn't look for work yet</EmptyTitle>
            <EmptyDescription>
              To take in GitHub issues with a label of yours, pull requests that ask for your review, or dependency updates, or to start work at set times, add an automation to your factory, as FACTORY.md shows. For issues you can also add this to config.json in the
              Kiln home folder, then restart Kiln:
              <code className="mt-2 block font-mono">{'"sources": { "github": { "label": "your-label" } }'}</code>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {data && data.sources.length > 0 && (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {data.sources.map((source) => (
            <KindCard key={kindKey(source.name, source.automation?.name)} source={source} />
          ))}
        </div>
      )}
      {sending.map(({ name, title, updates }) => (
        <Updates key={name} title={title} updates={updates} />
      ))}
    </>
  )
}

function KindCard({ source }: { source: SourceStatus }) {
  const now = useNow(60_000)
  const { automation, ready, checkedAt, down, retryAt, problems, skipped, pausedAt, held, addedToday, newTasksPerDay, nextAt, schedule } = source
  const isOff = automation?.enabled === false
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2>{kindLabel(source)}</h2>
          <Status source={source} />
        </CardTitle>
        <CardDescription className="col-span-full row-start-2">
          {ready}.{source.name === 'update' ? ` Kiln runs the repository's checks on each${automation?.stage ? `, and then has an agent judge it at “${nameLabel(automation.stage)}”` : ''}.` : automation && ` Tasks begin at ${automation.stage ? `“${nameLabel(automation.stage)}”` : 'the first stage'}.`}
        </CardDescription>
        {!isOff && (
          <CardAction className="row-span-1">
            <KindButtons source={source} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {schedule?.next && <p>Runs next {resetLabel(schedule.next, now)}.</p>}
        {isOff && <p>Nothing new {schedule ? 'starts' : 'comes in'}, because automations/{automation.name}/automation.md says “enabled: false”.</p>}
        {pausedAt && !isOff && (
          <p>
            You paused it {whenLabel(pausedAt, now)}. Nothing new starts, and tasks that have started go on.{schedule && ' Times that pass until you resume it are left out.'}{held > 0 && ` ${itemsLabel(source.name, held)} ${held === 1 ? 'waits' : 'wait'} until you resume it.`}
          </p>
        )}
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
        {!isOff && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-3">
              <span className="tabular-nums">
                {addedToday} of {newTasksPerDay} in 24 hours
              </span>
              <LimitBar used={addedToday / newTasksPerDay} label={`Daily limit of ${kindLabel(source)}`} className="max-w-40 flex-1" />
            </div>
            {nextAt && !pausedAt && (
              <p className="text-destructive">
                {limitLabel(source, now)} To allow more, change newTasksPerDay in {automation ? `automations/${automation.name}/automation.md` : 'config.json'}.
              </p>
            )}
          </div>
        )}
        <Skipped items={skipped} />
        <p className="text-xs text-muted-foreground">
          {checkedAt && `Last looked ${whenLabel(checkedAt, now)}. `}
          <Link href={kindHref(source.name, automation?.name)} className="underline underline-offset-4">
            See its tasks
          </Link>
          {(source.name !== 'update' || automation?.stage) && (
            <>
              {' or '}
              <Link href={wayHref(automation?.stage)} className="underline underline-offset-4">
                what they go through
              </Link>
            </>
          )}
        </p>
      </CardContent>
    </Card>
  )
}

function Skipped({ items }: { items: SkippedItem[] }) {
  const now = useNow(60_000)
  if (items.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">Skipped</h3>
      <ul className="flex flex-col gap-3">
        {items.map(({ key, title, url, reason, dueAt, taskId }) => (
          <li key={key} className="flex flex-col wrap-anywhere">
            <span>
              {url ? (
                <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                  {title}
                </a>
              ) : dueAt ? (
                `The run due ${dueLabel(dueAt, now)}`
              ) : (
                title
              )}{' '}
              <span className="text-xs text-muted-foreground">{key}</span>
            </span>
            <span className="text-muted-foreground">
              {reason}.
              {taskId !== undefined && (
                <>
                  {' '}
                  <Link href={`/tasks/${taskId}`} className="underline underline-offset-4">
                    See that task
                  </Link>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function KindButtons({ source: { name, automation, pausedAt, schedule } }: { source: SourceStatus }) {
  const [isSent, setSent] = useState(false)
  const [error, setError] = useState<string>()
  const send = async (request: () => Promise<void>) => {
    setSent(true)
    setError(undefined)
    try {
      await request()
    } catch (err) {
      setError((err as Error).message)
    }
    setSent(false)
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-2">
        {schedule && automation && !pausedAt && (
          <Button variant="outline" size="sm" disabled={isSent} onClick={() => void send(() => runNow(automation.name))}>
            <ZapIcon aria-hidden data-icon="inline-start" />
            Run now
          </Button>
        )}
        <Button variant="outline" size="sm" disabled={isSent} onClick={() => void send(() => pauseKind(name, automation?.name, !pausedAt))}>
          {pausedAt ? <PlayIcon aria-hidden data-icon="inline-start" /> : <PauseIcon aria-hidden data-icon="inline-start" />}
          {pausedAt ? 'Resume' : 'Pause'}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

/** What Kiln tells the source about its tasks. */
function Updates({ title, updates }: { title: string; updates?: StatusUpdatesInfo }) {
  const missing = updates ? PROGRESS.filter((progress) => !updates.supported.includes(progress)) : []
  return (
    <section className="flex flex-col gap-3 text-sm">
      <h2 className="text-base font-semibold">Status sent back to {title}</h2>
      {!updates && <p className="text-muted-foreground">Turned off. Kiln only reads from there.</p>}
      {updates && (
        <p>
          Kiln shows on the item itself: {listLabel(updates.supported)}.{missing.length > 0 && ` It doesn't show ${listLabel(missing)}.`}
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

/** Nothing when all is well. */
function Status({ source }: { source: SourceStatus }) {
  const { automation, checkedAt, down, pausedAt } = source
  if (automation?.enabled === false) return <Badge variant="outline">Turned off</Badge>
  if (down) return <Badge variant="destructive">Not working</Badge>
  if (hasProblem(source)) return <Badge variant="destructive">Partly working</Badge>
  if (pausedAt) return <Badge variant="outline">Paused</Badge>
  if (!checkedAt) return <Badge variant="outline">Looking for the first time</Badge>
  return null
}
