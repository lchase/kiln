import { useState, type ReactNode } from 'react'
import { CheckIcon, GitPullRequestIcon, InboxIcon, ListTreeIcon, LoaderCircleIcon, PlusIcon, TicketIcon, type LucideIcon } from 'lucide-react'
import type { TicketPlanSummary } from '../../src/plan.js'
import type { PlanWindow, SourceStatus, StageSummary, TaskState, TaskSummary } from '../../src/task.js'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useFactory, useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { ACTORS, asksLabel, costLabel, groupTasks, issueLabel, limitLabel, pullRequestLabel, currentCheckLabel, stateTone, taskLabel, ticketCount, totals, visitLabel, waitLabel, whenLabel, windowLabel, workerOf } from '@/lib/task-view'
import { cn } from '@/lib/utils'

const newTask = (
  <Button asChild>
    <Link href="/tasks/new">
      <PlusIcon aria-hidden /> New task
    </Link>
  </Button>
)

export function TasksPage({ tasks, sources, plans = [], windows = [] }: { tasks: TaskSummary[]; sources: SourceStatus[]; plans?: TicketPlanSummary[]; windows?: PlanWindow[] }) {
  const groups = groupTasks(tasks)
  // Only for the worker of each running stage. New tasks run on this version, so older ones may show another worker.
  const stages = useFactory().data?.stages ?? []
  return (
    <>
      <PageHeader title="Tasks" actions={newTask}>
        <Counts tasks={tasks} />
        <DailyLimits sources={sources} />
        <PlanUse windows={windows} />
      </PageHeader>
      {plans.length > 0 && <Plans plans={plans} />}
      {tasks.length === 0 && plans.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No tasks yet</EmptyTitle>
            <EmptyDescription>Add the first one, or let Kiln take them from one of your sources, and watch it go through your workflow here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          {GROUP_ORDER.map((group) => groups[group].length > 0 && <TaskGroup key={group} group={group} tasks={groups[group]} stages={stages} />)}
        </>
      )}
    </>
  )
}

/** How many tasks need you, run and wait to run, and what they cost. Zeros are left out. */
export function Counts({ tasks }: { tasks: TaskSummary[] }) {
  const { running, queued, blocked, waiting, usage } = totals(tasks)
  const hasCost = usage.usd === undefined ? usage.tokens > 0 : usage.usd > 0
  return (
    <>
      {waiting > 0 && <span className="text-human">{waiting} needs you</span>}
      {running > 0 && <span>{running} running</span>}
      {queued > 0 && <span>{queued} queued</span>}
      {blocked > 0 && <span>{blocked} blocked</span>}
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
      <Link key={name} href="/sources" title={limitLabel(source, now)} className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1 hover:underline', nextAt && 'text-changes')}>
        <span className="tabular-nums">
          {addedToday} of {newTasksPerDay} new from {title} in 24h
        </span>
        <Progress
          value={Math.min(100, (addedToday / newTasksPerDay) * 100)}
          aria-label={`Daily limit of ${title}`}
          className={cn('h-1 w-16 bg-muted [&>[data-slot=progress-indicator]]:bg-muted-foreground', nextAt && '[&>[data-slot=progress-indicator]]:bg-changes')}
        />
        {nextAt && <span>{limitLabel(source, now)}</span>}
      </Link>
    )
  })
}

/** From here on, a limit of your Claude plan stands out. */
const NEARLY_USED = 0.9

/** How full the limits of your Claude plan are. Nothing with an API key. */
function PlanUse({ windows }: { windows: PlanWindow[] }) {
  const now = useNow(60_000)
  return windows.map((window) => {
    const isNearlyUsed = window.used >= NEARLY_USED
    return (
      <span key={window.limit} className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', isNearlyUsed && 'text-changes')}>
        <span className="tabular-nums">{windowLabel(window, now)}</span>
        <Progress
          value={Math.min(100, window.used * 100)}
          aria-label={`Claude's ${window.limit} limit`}
          className={cn('h-1 w-16 bg-muted [&>[data-slot=progress-indicator]]:bg-muted-foreground', isNearlyUsed && '[&>[data-slot=progress-indicator]]:bg-changes')}
        />
      </span>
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
        const asks = asksLabel(task)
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
      { head: 'Stage', className: 'w-[30%]', cell: (task, { now }) => stageOf(task, now) },
      { head: 'Worker', className: 'w-[15%]', cell: (task, { stages }) => (task.state === 'running' && task.visit && workerOf(stages, task.visit)) || undefined },
      // Each step of a task is a change, so its last one is when its stage started.
      { head: 'Time', className: 'w-36', isNumber: true, cell: (task, { now }) => <span title={new Date(task.updatedAt).toLocaleString()}>{waitLabel(now.getTime() - Date.parse(task.updatedAt))}</span> },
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

/** Tickets that were handed over together, newest first. */
function Plans({ plans }: { plans: TicketPlanSummary[] }) {
  const now = useNow(60_000)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ListTreeIcon aria-hidden className="size-4" />
        Plans
      </h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50">
        {plans.toReversed().map(({ id, title, repo, tickets, createdAt, asks, isApproved }) => (
          <li key={id} className="flex flex-col gap-1 p-4 text-sm md:px-2 md:py-3">
            <Link href={`/plans/${id}`} className="font-semibold wrap-anywhere hover:underline">
              {title}
            </Link>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              {asks && <span className="text-human">{asks}</span>}
              <span className="wrap-anywhere">{repo}</span>
              <span>{ticketCount(tickets)}, {isApproved ? 'approved' : 'none started'}</span>
              <span>Added {whenLabel(createdAt, now)}</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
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
        {task.state !== quiet && <Badge variant={stateTone(task.state)}>{taskLabel(task)}</Badge>}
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
function stageOf(task: TaskSummary, now: Date): ReactNode | undefined {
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
  if (task.state === 'blocked') return task.reason && <span className="line-clamp-2 wrap-anywhere">{task.reason}</span>
  if (task.state !== 'running' || !task.visit) return undefined
  const { currentCheck } = task
  return (
    <span className="flex flex-col gap-1 wrap-anywhere">
      {visitLabel(task.visit)}
      {currentCheck && (
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {currentCheckLabel(currentCheck)}: <code className="font-mono">{currentCheck.command}</code>, {waitLabel(now.getTime() - Date.parse(currentCheck.startedAt))}
        </span>
      )}
    </span>
  )
}

function Added({ task, now }: { task: TaskSummary; now: Date }) {
  return (
    <time dateTime={task.createdAt} title={new Date(task.createdAt).toLocaleString()}>
      {whenLabel(task.createdAt, now)}
    </time>
  )
}
