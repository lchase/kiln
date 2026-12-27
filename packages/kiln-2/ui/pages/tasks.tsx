import { useState, type ReactNode } from 'react'
import { PlusIcon } from 'lucide-react'
import type { SourceStatus, TaskSummary } from '../../src/task.js'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { ACTORS, costLabel, limitLabel, pullRequestLabel, sourceLabel, splitTasks, stateLabel, stateTone, totals, visitLabel, whenLabel } from '@/lib/task-view'
import { cn } from '@/lib/utils'

const newTask = (
  <Button asChild>
    <Link href="/tasks/new">
      <PlusIcon aria-hidden /> New task
    </Link>
  </Button>
)

export function TasksPage({ tasks, sources }: { tasks: TaskSummary[]; sources: SourceStatus[] }) {
  const { open, over } = splitTasks(tasks)
  return (
    <>
      <PageHeader title="Tasks" actions={newTask}>
        Every piece of work Kiln has taken in
      </PageHeader>
      {tasks.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No tasks yet</EmptyTitle>
            <EmptyDescription>Add the first one, or let Kiln take them from one of your sources, and watch it go through your workflow here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Totals tasks={tasks} />
          <DailyLimits sources={sources} />
          {open.length > 0 && <TaskList title="Not finished" tasks={open} />}
          {over.length > 0 && <OverTasks tasks={over} />}
        </>
      )}
    </>
  )
}

export function Totals({ tasks }: { tasks: TaskSummary[] }) {
  const { running, queued, waiting, usage } = totals(tasks)
  const tiles: { label: string; value: ReactNode; className?: string }[] = [
    { label: 'Running', value: running },
    { label: 'Queued', value: queued },
    { label: 'Waiting on you', value: waiting, className: waiting > 0 ? 'text-human' : undefined },
    { label: 'Spent so far', value: costLabel(usage) },
  ]
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map(({ label, value, className }) => (
        <Card key={label} className="gap-1 py-4">
          <CardHeader className="gap-1 px-4">
            <CardDescription>{label}</CardDescription>
            <CardTitle className={cn('text-2xl tabular-nums', className)}>{value}</CardTitle>
          </CardHeader>
        </Card>
      ))}
    </div>
  )
}

/** How much of each source's daily limit is used, because work stops coming in once it is. */
function DailyLimits({ sources }: { sources: SourceStatus[] }) {
  const now = useNow(60_000)
  return sources.map((source) => {
    const { name, title, addedToday, newTasksPerDay, nextAt } = source
    return (
      <Card key={name} className="py-4">
        <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 text-sm">
          <span>
            <span className="font-semibold tabular-nums">
              {addedToday} of {newTasksPerDay}
            </span>{' '}
            new tasks from {title} in the last 24 hours
          </span>
          <Progress value={Math.min(100, (addedToday / newTasksPerDay) * 100)} aria-label={`Daily limit of ${title}`} className="w-40 max-sm:w-full" />
          <span className={nextAt ? 'text-changes' : 'text-muted-foreground'}>{limitLabel(source, now)}</span>
          <Link href="/sources" className="underline underline-offset-4 sm:ml-auto">
            Sources
          </Link>
        </CardContent>
      </Card>
    )
  })
}

/** How many finished tasks show at first. */
const OVER_AT_FIRST = 20

function OverTasks({ tasks }: { tasks: TaskSummary[] }) {
  const [showsAll, setShowsAll] = useState(false)
  const shown = showsAll ? tasks : tasks.slice(0, OVER_AT_FIRST)
  return (
    <>
      <TaskList title="Finished" tasks={shown} />
      {shown.length < tasks.length && (
        <Button variant="outline" className="self-center" onClick={() => setShowsAll(true)}>
          Show the other {tasks.length - shown.length}
        </Button>
      )}
    </>
  )
}

/** A table, or on a phone one card for each task. */
function TaskList({ title, tasks }: { title: string; tasks: TaskSummary[] }) {
  // Only to turn "14:05" into "Yesterday" at midnight.
  const now = useNow(60_000)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{title}</h2>
      <ul className="flex flex-col gap-2 md:hidden">
        {tasks.map((task) => (
          <li key={task.id} className="flex flex-col gap-2 rounded-md border bg-card p-4 text-sm">
            <TaskName task={task} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <Badge variant={stateTone(task.state)}>{stateLabel(task.state)}</Badge>
              {(task.visit || task.pullRequest) && <Where task={task} />}
              <Added task={task} now={now} />
              {task.usage.tokens > 0 && <span>{costLabel(task.usage)}</span>}
            </div>
          </li>
        ))}
      </ul>
      <Card className="overflow-hidden py-0 max-md:hidden">
        <CardContent className="px-0">
          <Table className="min-w-3xl table-fixed">
            <TableHeader>
              <TableRow>
                {/* Fixed widths, so that the columns of both tables line up. */}
                <TableHead>Task</TableHead>
                <TableHead className="w-[21%]">Source</TableHead>
                <TableHead className="w-28">Status</TableHead>
                <TableHead className="w-[17%]">Where it is</TableHead>
                <TableHead className="w-24">Added</TableHead>
                <TableHead className="w-24 text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => (
                <TableRow key={task.id}>
                  <TableCell>
                    <TaskName task={task} />
                  </TableCell>
                  <TableCell className="wrap-anywhere">{sourceLabel(task)}</TableCell>
                  <TableCell>
                    <Badge variant={stateTone(task.state)}>{stateLabel(task.state)}</Badge>
                  </TableCell>
                  <TableCell>
                    <Where task={task} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Added task={task} now={now} />
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">{costLabel(task.usage)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </section>
  )
}

function TaskName({ task }: { task: TaskSummary }) {
  return (
    <div>
      <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
        {task.title}
      </Link>
      <div className="text-xs text-muted-foreground">{task.repo}</div>
    </div>
  )
}

/** The pull request once there is one, with who acts next on it. Before that, the stage. */
function Where({ task }: { task: TaskSummary }) {
  if (task.pullRequest) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <a href={task.pullRequest} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          {pullRequestLabel(task.pullRequest)}
        </a>
        {task.turn && task.state === 'in_review' && (
          <span className={cn('basis-full text-xs whitespace-normal wrap-anywhere', task.turn.who === 'you' ? 'text-changes' : 'text-muted-foreground')}>
            {ACTORS[task.turn.who].label}: {task.turn.why}
          </span>
        )}
      </span>
    )
  }
  return <span>{task.visit ? visitLabel(task.visit) : '–'}</span>
}

function Added({ task, now }: { task: TaskSummary; now: Date }) {
  return (
    <time dateTime={task.createdAt} title={new Date(task.createdAt).toLocaleString()}>
      {whenLabel(task.createdAt, now)}
    </time>
  )
}
