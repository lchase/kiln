import { useState } from 'react'
import { ChartColumnIcon, ShapesIcon, type LucideIcon } from 'lucide-react'
import type { FinishedTask } from '../../src/results.js'
import { counts } from '../../src/results.js'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { useFinished, useNow } from '@/lib/api'
import { changeMeasures, leftOut, otherMeasures, PERIOD_AT_FIRST, periodLabel, PERIODS, pickTasks, type Measure } from '@/lib/results-view'
import { Link, useQuery } from '@/lib/router'
import { kindOf, whenLabel } from '@/lib/task-view'

/** `version` changes with the tasks, to load the numbers again. */
export function ResultsPage({ version }: { version: number }) {
  const { data, error } = useFinished(version)
  return (
    <>
      <PageHeader title="Results">What came of the work that has ended, and what it cost.</PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The results couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && <Loading />}
      {data && <ResultList all={data.tasks} />}
    </>
  )
}

export function ResultList({ all }: { all: FinishedTask[] }) {
  const now = useNow(60_000)
  const [weeks, setWeeks] = useQuery('weeks')
  const [repo, setRepo] = useQuery('repo')
  const [kind, setKind] = useQuery('kind')
  if (!all.some(counts)) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No work has ended yet</EmptyTitle>
          <EmptyDescription>Once a task is merged, rejected or cancelled, you see here what it cost, how long it took and how often it needed you.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  const period = weeks === 'ever' ? undefined : (PERIODS.find((count) => String(count) === weeks) ?? PERIOD_AT_FIRST)
  const { tasks, before } = pickTasks(all, { weeks: period, repo, kind }, now)
  const sorted = (options: [string, string][]) => [...new Map(options)].sort(([, a], [, b]) => a.localeCompare(b))
  const repos = sorted(all.map((task) => [task.repo, task.repo]))
  const kinds = sorted(all.map((task) => [kindOf(task).key, kindOf(task).label]))
  const changes = changeMeasures(tasks, before)
  const others = otherMeasures(tasks, before)
  const notes = leftOut(tasks)
  const earlier = period && (period === 1 ? 'the week before' : `the ${period} weeks before`)
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <PickFilter label="Ended" all="At any time" options={PERIODS.map((count) => [String(count), periodLabel(count)])} wanted={period === undefined ? undefined : String(period)} onChange={(next) => setWeeks(next === undefined ? 'ever' : next === String(PERIOD_AT_FIRST) ? undefined : next)} />
        {(repos.length > 1 || repo !== undefined) && <PickFilter label="Repository" options={repos} wanted={repo} onChange={setRepo} unknown="Another one" />}
        {(kinds.length > 1 || kind !== undefined) && <PickFilter label="Kind of work" options={kinds} wanted={kind} onChange={setKind} />}
      </div>
      {changes.length > 0 ? (
        <Measures title="Changes" icon={ChartColumnIcon} measures={changes} earlier={earlier} now={now} />
      ) : (
        <p className="text-sm text-muted-foreground">{others.length > 0 ? 'No change has ended in this time.' : 'Nothing of this has ended in this time.'}</p>
      )}
      {others.length > 0 && <Measures title="Other work" icon={ShapesIcon} measures={others} earlier={earlier} now={now} />}
      {notes.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </>
  )
}

/** One row for each number, which opens the tasks behind it. */
function Measures({ title, icon: Icon, measures, earlier, now }: { title: string; icon: LucideIcon; measures: Measure[]; earlier?: string; now: Date }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Icon aria-hidden className="size-4" />
        {title}
      </h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50">
        {measures.map((measure) => (
          <li key={measure.name} className="p-4">
            <Fold title={<MeasureRow measure={measure} earlier={earlier} />}>
              <TaskList measure={measure} now={now} />
            </Fold>
          </li>
        ))}
      </ul>
    </section>
  )
}

function MeasureRow({ measure: { name, value, about, before }, earlier }: { measure: Measure; earlier?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-semibold">{name}</span>
        <span className="font-mono tabular-nums">{value}</span>
      </span>
      <span className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="max-w-[70ch]">{about}</span>
        {before && earlier && (
          <span className="tabular-nums">
            {before} in {earlier}
          </span>
        )}
      </span>
    </span>
  )
}

/** How many of the tasks behind a number show at first. */
const TASKS_AT_FIRST = 10

function TaskList({ measure: { name, tasks, each }, now }: { measure: Measure; now: Date }) {
  const [showsAll, setShowsAll] = useState(false)
  const shown = showsAll ? tasks : tasks.slice(0, TASKS_AT_FIRST)
  return (
    <div className="flex flex-col gap-3 pt-3 pl-6">
      <ul aria-label={`Tasks behind “${name}”`} className="flex flex-col gap-3">
        {shown.map((task) => (
          <li key={task.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span className="flex min-w-0 flex-col">
              <Link href={`/tasks/${task.id}`} className="wrap-anywhere hover:underline">
                {task.title}
              </Link>
              <span className="text-xs wrap-anywhere text-muted-foreground">
                {task.repo}, ended {whenLabel(task.record.endedAt, now)}
              </span>
            </span>
            <span className="tabular-nums">{each(task)}</span>
          </li>
        ))}
      </ul>
      {shown.length < tasks.length && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setShowsAll(true)}>
          Show the other {tasks.length - shown.length}
        </Button>
      )}
    </div>
  )
}
