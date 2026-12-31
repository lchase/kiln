import { useState, type ReactNode } from 'react'
import { ChartColumnIcon, ShapesIcon, type LucideIcon } from 'lucide-react'
import { counts, resultsOf, type FinishedTask } from '../../src/results.js'
import { Bars, Columns, type Series } from '@/components/chart'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { useFinished, useNow } from '@/lib/api'
import { afterwardsKinds, amountOf, changeMeasures, leftOut, otherMeasures, PERIOD_AT_FIRST, periodLabel, PERIODS, pickTasks, stepKinds, stretchesOf, type Measure } from '@/lib/results-view'
import { Link, useQuery } from '@/lib/router'
import { kindOf, waitLabel, whenLabel } from '@/lib/task-view'

/** `version` changes with the tasks, to load the numbers again. */
export function ResultsPage({ version }: { version: number }) {
  const { data, error } = useFinished(version)
  return (
    <>
      <PageHeader
        title="Results"
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/results/setbacks">What went wrong</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/results/problems">Recurring problems</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/results/versions">Compare versions of the factory</Link>
            </Button>
          </>
        }
      >
        What came of the work that has ended, and what it cost.
      </PageHeader>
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
        <Changes measures={changes} tasks={tasks} weeks={period} earlier={earlier} now={now} />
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

const ENDS: Record<Series, string> = { usual: 'Merged', notable: 'Came to nothing' }
const WAITS: Record<Series, string> = { usual: 'Agents, checks and others', notable: 'Waited for you' }
/** How many of the merged changes have a bar. */
const BARS = 6

/** The numbers about changes, each with its chart. */
function Changes({ measures, tasks, weeks, earlier, now }: { measures: Measure[]; tasks: FinishedTask[]; weeks?: number; earlier?: string; now: Date }) {
  const { changes, merged } = resultsOf(tasks)
  const stretches = stretchesOf(tasks, weeks, now)
  const amount = amountOf(changes)
  const slowest = merged.toSorted((a, b) => b.record.totalMs - a.record.totalMs).slice(0, BARS)
  const charts: Record<string, ReactNode> = {
    cost: <Columns label="What the changes that ended cost, over time" names={ENDS} format={amount.format} columns={stretches.map(({ label, merged: usual, lost }) => ({ label, usual: amount.of(usual), notable: amount.of(lost) }))} />,
    merged: <Columns label="How many changes ended, over time" names={ENDS} format={String} isWhole columns={stretches.map(({ label, merged: usual, lost }) => ({ label, usual: usual.length, notable: lost.length }))} />,
    steps: <Bars names={{ usual: 'As planned', notable: 'More than planned' }} bars={stepKinds(changes).map(({ name, count, isPlanned }) => ({ key: name, name, value: String(count), usual: isPlanned ? count : 0, notable: isPlanned ? 0 : count }))} />,
    undone: merged.length > 0 && <Bars names={{ usual: 'There, as far as Kiln knows', notable: 'Undone' }} bars={afterwardsKinds(merged).map(({ name, count, isUndone }) => ({ key: name, name, value: String(count), usual: isUndone ? 0 : count, notable: isUndone ? count : 0 }))} />,
    time: slowest.length > 0 && (
      <Bars
        names={WAITS}
        bars={slowest.map(({ id, title, record: { totalMs, yourMs } }) => ({ key: id, name: title, href: `/tasks/${id}`, value: waitLabel(totalMs), usual: totalMs - yourMs, notable: yourMs, about: `It waited for you for ${waitLabel(yourMs)} of ${waitLabel(totalMs)}.` }))}
      />
    ),
  }
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ChartColumnIcon aria-hidden className="size-4" />
        Changes
      </h2>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
        {measures.map((measure) => (
          <Panel key={measure.name} measure={measure} earlier={earlier} now={now}>
            {charts[measure.id]}
          </Panel>
        ))}
      </div>
    </section>
  )
}

function Panel({ measure, earlier, now, children }: { measure: Measure; earlier?: string; now: Date; children: ReactNode }) {
  const { name, value, about, before, tasks } = measure
  return (
    <section aria-label={name} className="flex min-w-0 flex-col gap-4 rounded-md bg-muted/50 p-4 lg:odd:last:col-span-2">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">{name}</h3>
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className="text-2xl font-semibold">{value}</span>
          {before && earlier && (
            <span className="text-xs text-muted-foreground">
              {before} in {earlier}
            </span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">{about}</p>
      </div>
      {children}
      {tasks.length > 0 && (
        <div className="mt-auto">
          <Fold title={tasks.length === 1 ? 'See the task behind it' : `See the ${tasks.length} tasks behind it`}>
            <TaskList measure={measure} now={now} />
          </Fold>
        </div>
      )}
    </section>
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
