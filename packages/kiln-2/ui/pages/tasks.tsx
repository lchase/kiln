import { useId, useState, type ReactNode } from 'react'
import { CheckIcon, Columns3Icon, InboxIcon, ListIcon, ListTreeIcon, LoaderCircleIcon, PlusIcon, type LucideIcon } from 'lucide-react'
import type { TicketPlanSummary } from '../../src/plan.js'
import { isFinal, kindKey, type PlanWindow, type SourceStatus, type StageSummary, type TaskState, type TaskSummary } from '../../src/task.js'
import { PageHeader } from '@/components/page-header'
import { TaskBoard } from '@/components/task-board'
import { CurrentCheckLine, IssueLink, PullRequestLink } from '@/components/task-links'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useFactory, useNow } from '@/lib/api'
import { Link, useQuery } from '@/lib/router'
import { ACTORS, asksLabel, costLabel, groupTasks, progressLabel, kindLabel, kindOf, limitLabel, stateTone, taskLabel, ticketCount, totals, visitLabel, waitLabel, whenLabel, windowLabel, workerOf } from '@/lib/task-view'
import { useTasksView, type TasksView } from '@/lib/tasks-view-choice'
import { cn } from '@/lib/utils'

const newTask = (
  <Button asChild>
    <Link href="/tasks/new">
      <PlusIcon aria-hidden /> New task
    </Link>
  </Button>
)

/** No kind has a name without a slash. */
const ALL = 'all'

export function TasksPage({ tasks: all, sources, plans: allPlans = [], windows = [] }: { tasks: TaskSummary[]; sources: SourceStatus[]; plans?: TicketPlanSummary[]; windows?: PlanWindow[] }) {
  const [wanted, setWanted] = useQuery('kind')
  const [view, setView] = useTasksView()
  const kinds = [...new Map(all.map((task) => [kindOf(task).key, kindOf(task).label]))].sort(([, a], [, b]) => a.localeCompare(b))
  const tasks = wanted === undefined ? all : all.filter((task) => kindOf(task).key === wanted)
  const plans = wanted === undefined ? allPlans : allPlans.filter(({ taskIds }) => tasks.some(({ id }) => taskIds.includes(id)))
  const active = plans.filter(({ isApproved, isEnded, taskIds }) => isApproved && !isEnded && tasks.some(({ id, state }) => taskIds.includes(id) && !isFinal(state)))
  // They show with their plan. What needs you is in that group too, as it may not wait until you look there.
  const inPlans = new Set(active.flatMap(({ taskIds }) => taskIds))
  const { needsYou, ...others } = groupTasks(tasks)
  const groups = { needsYou, running: others.running.filter(({ id }) => !inPlans.has(id)), finished: others.finished.filter(({ id }) => !inPlans.has(id)) }
  // Only for the worker of each running stage. New tasks run on this version, so older ones may show another worker.
  const stages = useFactory().data?.stages ?? []
  const showsKind = kinds.length > 1 && wanted === undefined
  return (
    <>
      <PageHeader title="Tasks" actions={newTask}>
        <Counts tasks={tasks} plans={plans.filter(({ asks }) => asks).length} />
        <DailyLimits sources={sources} />
        <PlanUse windows={windows} />
      </PageHeader>
      {all.length === 0 && allPlans.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No tasks yet</EmptyTitle>
            <EmptyDescription>Add the first one, or let Kiln take them from your issues, and watch it go through your workflow here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Tabs value={view} onValueChange={(next) => setView(next as TasksView)} className="gap-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {(kinds.length > 1 || wanted !== undefined) && <KindFilter kinds={kinds} wanted={wanted} onChange={setWanted} />}
            <TabsList aria-label="View" className="sm:ml-auto">
              <TabsTrigger value="list">
                <ListIcon aria-hidden /> List
              </TabsTrigger>
              <TabsTrigger value="board">
                <Columns3Icon aria-hidden /> Board
              </TabsTrigger>
            </TabsList>
          </div>
          {wanted !== undefined && tasks.length === 0 && <p className="text-sm text-muted-foreground">There are no tasks of this kind.</p>}
          <TabsContent value="list" className="flex min-w-0 flex-col gap-6">
            {plans.length > 0 && <Plans plans={plans} tasks={tasks} />}
            {GROUP_ORDER.map((group) => groups[group].length > 0 && <TaskGroup key={group} group={group} tasks={groups[group]} stages={stages} showsKind={showsKind} />)}
          </TabsContent>
          <TabsContent value="board" className="min-w-0">
            <TaskBoard tasks={tasks} plans={plans} all={{ tasks: all, plans: allPlans }} stages={stages} showsKind={showsKind} />
          </TabsContent>
        </Tabs>
      )}
    </>
  )
}

function KindFilter({ kinds, wanted, onChange }: { kinds: [string, string][]; wanted?: string; onChange: (kind: string | undefined) => void }) {
  const id = useId()
  return (
    <Field orientation="horizontal" className="w-auto items-center">
      <FieldLabel htmlFor={id} className="flex-none self-center">Kind of work</FieldLabel>
      <Select value={wanted ?? ALL} onValueChange={(kind) => onChange(kind === ALL ? undefined : kind)}>
        <SelectTrigger id={id} className="w-52">
          <SelectValue placeholder="Another kind" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={ALL}>All</SelectItem>
            {kinds.map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}

/** How many tasks need you, run and wait to run, and what they cost. Zeros are left out. `plans` need you too, as in the Inbox. */
export function Counts({ tasks, plans = 0 }: { tasks: TaskSummary[]; plans?: number }) {
  const { running, queued, blocked, usage, ...counted } = totals(tasks)
  const waiting = counted.waiting + plans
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
  return sources.filter(({ automation }) => automation?.enabled !== false).map((source) => {
    const title = kindLabel(source)
    const { name, automation, pausedAt, addedToday, newTasksPerDay, nextAt } = source
    const key = kindKey(name, automation?.name)
    if (pausedAt) {
      return (
        <Link key={key} href="/automations" className="hover:underline">
          {title}: paused
        </Link>
      )
    }
    return (
      <Link key={key} href="/automations" title={limitLabel(source, now)} className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1 hover:underline', nextAt && 'text-changes')}>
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
      { head: 'Waiting', className: 'w-36', isNumber: true, cell: (task, { now }) => waitLabel(now.getTime() - Date.parse(task.updatedAt)) },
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
      { head: 'Result', className: 'w-[22%]', cell: (task) => (task.pullRequest ? <PullRequestLink url={task.pullRequest} /> : (task.outcome ?? (task.state === 'done' ? 'No pull request' : undefined))) },
      { head: 'Added', className: 'w-24', cell: (task, { now }) => <Added task={task} now={now} /> },
      { head: 'Cost', className: 'w-24', isNumber: true, cell: (task) => (task.usage.tokens > 0 ? costLabel(task.usage) : undefined) },
    ],
  },
}

/** Tickets that were handed over together, newest first. */
function Plans({ plans, tasks }: { plans: TicketPlanSummary[]; tasks: TaskSummary[] }) {
  const now = useNow(60_000)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ListTreeIcon aria-hidden className="size-4" />
        Plans
      </h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50">
        {plans.toReversed().map((plan) => (
          <PlanRow key={plan.id} plan={plan} tasks={tasks.filter(({ id }) => plan.taskIds.includes(id)).sort((a, b) => a.id - b.id)} now={now} />
        ))}
      </ul>
    </section>
  )
}

function PlanRow({ plan, tasks, now }: { plan: TicketPlanSummary; tasks: TaskSummary[]; now: Date }) {
  const { id, title, repo, tickets, createdAt, asks, isApproved, isPaused, isEnded } = plan
  return (
    <li className="flex flex-col gap-1 p-4 text-sm md:px-2 md:py-3">
      <Link href={`/plans/${id}`} className="font-semibold wrap-anywhere hover:underline">
        {title}
      </Link>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {asks && <span className="text-human">{asks}</span>}
        <span className="wrap-anywhere">{repo}</span>
        {isPaused && !asks && <span>Paused</span>}
        {isEnded && <span>Ended</span>}
        <span>{isApproved ? progressLabel(tasks) : `${ticketCount(tickets)}, none started`}</span>
        <span>Added {whenLabel(createdAt, now)}</span>
      </div>
      {!isEnded && <PlanTasks tasks={tasks} now={now} />}
    </li>
  )
}

/** The tasks of a plan that move or need you. The line above counts the rest, and the plan's page has them all. */
function PlanTasks({ tasks, now }: { tasks: TaskSummary[]; now: Date }) {
  const moving = tasks.filter(({ state }) => state !== 'blocked' && !isFinal(state))
  if (moving.length === 0) return null
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {moving.map((task) => (
        <li key={task.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <Link href={`/tasks/${task.id}`} className="wrap-anywhere hover:underline">
            {task.title}
          </Link>
          <Badge variant={stateTone(task.state)}>{taskLabel(task)}</Badge>
          <span className="min-w-0 text-xs text-muted-foreground">{stageOf(task, now)}</span>
        </li>
      ))}
    </ul>
  )
}

/** A table, or on a phone a list, on one soft surface. Finished tasks show the newest first, and more on request. */
function TaskGroup({ group, tasks, stages, showsKind }: { group: Group; tasks: TaskSummary[]; stages: StageSummary[]; showsKind: boolean }) {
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
            <TaskName task={task} quiet={quiet} showsKind={showsKind} />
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
                  <TaskName task={task} quiet={quiet} showsKind={showsKind} />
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

/** The title, and under it the repository, the kind of work, the issue and a state that the group's heading doesn't already say. */
function TaskName({ task, quiet, showsKind }: { task: TaskSummary; quiet: TaskState; showsKind: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
        {task.title}
      </Link>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {task.state !== quiet && <Badge variant={stateTone(task.state)}>{taskLabel(task)}</Badge>}
        <span className="wrap-anywhere">{task.repo}</span>
        {showsKind && <span className="wrap-anywhere">{kindOf(task).label}</span>}
        <IssueLink task={task} />
      </div>
    </div>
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
  if (task.isHeld) return 'You paused this kind of work'
  if (task.state === 'blocked') return task.reason && <span className="line-clamp-2 wrap-anywhere">{task.reason}</span>
  if (task.state !== 'running' || !task.visit) return undefined
  const { currentCheck } = task
  return (
    <span className="flex flex-col gap-1 wrap-anywhere">
      {visitLabel(task.visit)}
      {currentCheck && (
        <span className="line-clamp-2 text-xs text-muted-foreground">
          <CurrentCheckLine check={currentCheck} now={now} />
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
