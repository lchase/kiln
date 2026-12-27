import { useState, type ReactNode } from 'react'
import { CheckIcon, GitPullRequestIcon, InboxIcon, LoaderCircleIcon, PlusIcon, TicketIcon, type LucideIcon } from 'lucide-react'
import type { SourceStatus, StageSummary, TaskState, TaskSummary } from '../../src/task.js'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useFactory, useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { ACTORS, CAN_MERGE, costLabel, groupTasks, issueLabel, limitLabel, pullRequestLabel, reasonParts, stateLabel, stateTone, totals, visitLabel, waitLabel, whenLabel, workerOf } from '@/lib/task-view'
import { cn } from '@/lib/utils'

const newTask = (
  <Button asChild>
    <Link href="/tasks/new">
      <PlusIcon aria-hidden /> New task
    </Link>
  </Button>
)

export function TasksPage({ tasks, sources }: { tasks: TaskSummary[]; sources: SourceStatus[] }) {
  const groups = groupTasks(tasks)
  // Only for the worker of each running stage. New tasks run on this version, so older ones may show another worker.
  const stages = useFactory().data?.stages ?? []
  return (
    <>
      <PageHeader title="Tasks" actions={newTask}>
        <Counts tasks={tasks} />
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
          <DailyLimits sources={sources} />
          {GROUP_ORDER.map((group) => groups[group].length > 0 && <TaskGroup key={group} group={group} tasks={groups[group]} stages={stages} />)}
        </>
      )}
    </>
  )
}

/** How many tasks need you, run and wait to run, and what they cost. Zeros are left out. */
export function Counts({ tasks }: { tasks: TaskSummary[] }) {
  const { running, queued, waiting, usage } = totals(tasks)
  const hasCost = usage.usd === undefined ? usage.tokens > 0 : usage.usd > 0
  return (
    <>
      {waiting > 0 && <span className="text-human">{waiting} needs you</span>}
      {running > 0 && <span>{running} running</span>}
      {queued > 0 && <span>{queued} queued</span>}
      {hasCost && <span className="tabular-nums">{costLabel(usage)} spent</span>}
    </>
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

type Group = 'needsYou' | 'running' | 'finished'
const GROUP_ORDER: Group[] = ['needsYou', 'running', 'finished']

interface Context {
  now: Date
  stages: StageSummary[]
}

interface Column {
  head: string
  /** For the table. Fixed widths, so that the columns line up from one row to the next. */
  className?: string
  /** Numbers, which are end-aligned. */
  isNumber?: true
  /** Undefined when there is nothing to show. */
  cell: (task: TaskSummary, context: Context) => ReactNode | undefined
}

/** `quiet` is the state that the heading already names, so its rows don't say it again. */
const GROUPS: Record<Group, { title: string; icon: LucideIcon; quiet: TaskState; columns: Column[] }> = {
  needsYou: {
    title: 'Needs you',
    icon: InboxIcon,
    quiet: 'waiting',
    columns: [
      { head: 'Asks', className: 'w-[45%]', cell: (task) => {
        const asks = task.turn?.canMerge ? CAN_MERGE : task.reason && reasonParts(task.reason).words
        return asks && <span className="line-clamp-2 wrap-anywhere">{asks}</span>
      } },
      // Nothing changes on a task while it waits, so its last change is when it asked.
      { head: 'Waiting', className: 'w-28', isNumber: true, cell: (task, { now }) => waitLabel(now.getTime() - Date.parse(task.updatedAt)) },
    ],
  },
  running: {
    title: 'Running',
    icon: LoaderCircleIcon,
    quiet: 'running',
    columns: [
      { head: 'Stage', className: 'w-[30%]', cell: (task) => stageOf(task) },
      { head: 'Worker', className: 'w-[15%]', cell: (task, { stages }) => (task.state === 'running' && task.visit && workerOf(stages, task.visit)) || undefined },
      // Each step of a task is a change, so its last one is when its stage started.
      { head: 'Time', className: 'w-24', isNumber: true, cell: (task, { now }) => <span title={new Date(task.updatedAt).toLocaleString()}>{waitLabel(now.getTime() - Date.parse(task.updatedAt))}</span> },
    ],
  },
  finished: {
    title: 'Finished',
    icon: CheckIcon,
    quiet: 'done',
    columns: [
      { head: 'Pull request', className: 'w-[22%]', cell: (task) => task.pullRequest && <PullRequestLink url={task.pullRequest} /> },
      { head: 'Added', className: 'w-24', cell: (task, { now }) => <Added task={task} now={now} /> },
      { head: 'Cost', className: 'w-24', isNumber: true, cell: (task) => (task.usage.tokens > 0 ? costLabel(task.usage) : undefined) },
    ],
  },
}

/** A table, or on a phone a list, on one soft surface. Finished tasks show the newest first, and more on request. */
function TaskGroup({ group, tasks, stages }: { group: Group; tasks: TaskSummary[]; stages: StageSummary[] }) {
  const { title, icon: Icon, quiet, columns } = GROUPS[group]
  // Only to turn "14:05" into "Yesterday" at midnight, and to count the minutes.
  const now = useNow(60_000)
  const context = { now, stages }
  const [showsAll, setShowsAll] = useState(false)
  const shown = showsAll || group !== 'finished' ? tasks : tasks.slice(0, OVER_AT_FIRST)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Icon aria-hidden className="size-4" />
        {title}
      </h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 md:hidden">
        {shown.map((task) => (
          <li key={task.id} className="flex flex-col gap-2 p-4 text-sm">
            <TaskName task={task} quiet={quiet} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {columns.map(({ head, cell }) => {
                const value = cell(task, context)
                return (
                  value && (
                    <span key={head} className="min-w-0">
                      {value}
                    </span>
                  )
                )
              })}
            </div>
          </li>
        ))}
      </ul>
      <div className="overflow-hidden rounded-md bg-muted/50 max-md:hidden">
        <Table className="table-fixed">
          <TableHeader className="bg-transparent">
            <TableRow>
              <TableHead>Task</TableHead>
              {columns.map(({ head, className, isNumber }) => (
                <TableHead key={head} className={cn(className, isNumber && 'text-right')}>
                  {head}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((task) => (
              <TableRow key={task.id}>
                <TableCell className="whitespace-normal">
                  <TaskName task={task} quiet={quiet} />
                </TableCell>
                {columns.map(({ head, isNumber, cell }) => (
                  <TableCell key={head} className={isNumber ? 'text-right font-mono whitespace-nowrap tabular-nums' : 'whitespace-normal'}>
                    {cell(task, context) || '–'}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {shown.length < tasks.length && (
        <Button variant="outline" className="self-center" onClick={() => setShowsAll(true)}>
          Show the other {tasks.length - shown.length}
        </Button>
      )}
    </section>
  )
}

/** The title, and under it the repository, the issue and a state that the group's heading doesn't already say. */
function TaskName({ task, quiet }: { task: TaskSummary; quiet: TaskState }) {
  const issue = issueLabel(task)
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
        {task.title}
      </Link>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {task.state !== quiet && <Badge variant={stateTone(task.state)}>{stateLabel(task.state)}</Badge>}
        <span className="wrap-anywhere">{task.repo}</span>
        {issue &&
          (task.url ? (
            <a href={task.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 wrap-anywhere hover:underline">
              <TicketIcon aria-hidden className="size-3.5" />
              {issue}
            </a>
          ) : (
            <span className="inline-flex items-center gap-1 wrap-anywhere">
              <TicketIcon aria-hidden className="size-3.5" />
              {issue}
            </span>
          ))}
      </div>
    </div>
  )
}

function PullRequestLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
      <GitPullRequestIcon aria-hidden className="size-4 shrink-0" />
      {pullRequestLabel(url)}
    </a>
  )
}

/** The pull request once there is one, with who acts next on it. Before that, the stage. */
function stageOf(task: TaskSummary): ReactNode | undefined {
  if (task.pullRequest && task.state === 'in_review') {
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <PullRequestLink url={task.pullRequest} />
        {task.turn && (
          <span className={cn('basis-full text-xs wrap-anywhere', task.turn.who === 'you' ? 'text-changes' : 'text-muted-foreground')}>
            {ACTORS[task.turn.who].label}: {task.turn.why}
          </span>
        )}
      </span>
    )
  }
  return task.state === 'running' && task.visit ? <span className="wrap-anywhere">{visitLabel(task.visit)}</span> : undefined
}

function Added({ task, now }: { task: TaskSummary; now: Date }) {
  return (
    <time dateTime={task.createdAt} title={new Date(task.createdAt).toLocaleString()}>
      {whenLabel(task.createdAt, now)}
    </time>
  )
}
