import { useState } from 'react'
import type { FactoryVersion } from '../../src/factory-versions.js'
import type { ShownSetback } from '../../src/setbacks.js'
import { Bars } from '@/components/chart'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { useNow, useSetbacks, useVersions } from '@/lib/api'
import { PERIOD_AT_FIRST, periodLabel, PERIODS } from '@/lib/results-view'
import { Link, useQuery } from '@/lib/router'
import { aboutSetback, KIND_NAMES, kindBars, pickSetbacks, stageLabel, sumLabel } from '@/lib/setbacks-view'
import { whenLabel } from '@/lib/task-view'

/** `version` changes with the tasks, to load the list again. */
export function SetbacksPage({ version }: { version: number }) {
  const { data, error } = useSetbacks(version)
  const versions = useVersions(version).data?.versions ?? []
  return (
    <>
      <PageHeader title="What went wrong" above={<BackLink href="/results" label="Results" />}>
        Every time that work didn't go through at once, in tasks that have ended, with the reason.
      </PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The list couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && <Loading />}
      {data && <SetbackList all={data.setbacks} versions={versions} />}
    </>
  )
}

export function SetbackList({ all, versions = [] }: { all: ShownSetback[]; versions?: FactoryVersion[] }) {
  const now = useNow(60_000)
  const [weeks, setWeeks] = useQuery('weeks')
  const [repo, setRepo] = useQuery('repo')
  const [kind, setKind] = useQuery('kind')
  const [stage, setStage] = useQuery('stage')
  if (all.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>Nothing went wrong so far</EmptyTitle>
          <EmptyDescription>Once a task has ended, you see here where its work was sent back, which checks failed and what agents had to ask.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  const period = weeks === 'ever' ? undefined : (PERIODS.find((count) => String(count) === weeks) ?? PERIOD_AT_FIRST)
  const names = (values: string[], label = (value: string) => value) => [...new Set(values)].map((value): [string, string] => [value, label(value)]).sort(([, a], [, b]) => a.localeCompare(b))
  const repos = names(all.map((one) => one.repo))
  const stages = names(all.flatMap((one) => one.stage ?? []), stageLabel)
  // The bars say what the kinds are, so they go by everything else that you picked.
  const some = pickSetbacks(all, { weeks: period, repo, stage }, now)
  const shown = pickSetbacks(some, { kind }, now)
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <PickFilter label="Happened" all="At any time" options={PERIODS.map((count) => [String(count), periodLabel(count)])} wanted={period === undefined ? undefined : String(period)} onChange={(next) => setWeeks(next === undefined ? 'ever' : next === String(PERIOD_AT_FIRST) ? undefined : next)} />
        {(repos.length > 1 || repo !== undefined) && <PickFilter label="Repository" options={repos} wanted={repo} onChange={setRepo} unknown="Another one" />}
        {stages.length > 0 && <PickFilter label="Stage" options={stages} wanted={stage} onChange={setStage} unknown="Another one" />}
        <PickFilter label="What" options={Object.entries(KIND_NAMES)} wanted={kind} onChange={setKind} />
      </div>
      {some.length > 0 && (
        <section aria-label="How often" className="flex max-w-3xl flex-col gap-4 rounded-md bg-muted/50 p-4">
          <p className="text-sm">{sumLabel(some)}</p>
          <Bars bars={kindBars(some)} />
        </section>
      )}
      <Rows key={`${weeks} ${repo} ${stage} ${kind}`} setbacks={shown} versions={versions} now={now} />
    </>
  )
}

/** How many show at first. */
const AT_FIRST = 20

function Rows({ setbacks, versions, now }: { setbacks: ShownSetback[]; versions: FactoryVersion[]; now: Date }) {
  const [count, setCount] = useState(AT_FIRST)
  if (setbacks.length === 0) return <p className="text-sm text-muted-foreground">There is nothing like this.</p>
  return (
    <>
      <ul aria-label="What went wrong" className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {setbacks.slice(0, count).map((one) => (
          <li key={`${one.task} ${one.id}`} className="flex min-w-0 flex-col gap-2 p-4">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Badge variant="outline">{KIND_NAMES[one.kind]}</Badge>
              <Link href={`/tasks/${one.task}`} className="min-w-0 font-semibold wrap-anywhere hover:underline">
                {one.title}
              </Link>
            </span>
            <p className="line-clamp-4 max-w-[80ch] wrap-anywhere">{one.reason}</p>
            {one.troubles.length > 0 && (
              <Fold title={one.troubles.length === 1 ? 'What it was' : `The ${one.troubles.length} things it was about`}>
                <Troubles troubles={one.troubles} />
              </Fold>
            )}
            <p className="text-xs wrap-anywhere text-muted-foreground">
              {aboutSetback(one, versions.find(({ version }) => version === one.version)?.name)} · {whenLabel(one.at, now)}
            </p>
          </li>
        ))}
      </ul>
      {count < setbacks.length && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setCount(setbacks.length)}>
          Show the other {setbacks.length - count}
        </Button>
      )}
    </>
  )
}

const Troubles = ({ troubles }: Pick<ShownSetback, 'troubles'>) => (
  <ul className="flex flex-col gap-3 pt-3 pl-6">
    {troubles.map(({ text, place, isLog }, index) => (
      <li key={index} className="flex min-w-0 flex-col gap-1">
        {place && <span className="font-mono text-xs wrap-anywhere text-muted-foreground">{place}</span>}
        {isLog ? <pre className="max-h-72 overflow-auto rounded-sm bg-background p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{text}</pre> : <p className="max-w-[80ch] whitespace-pre-line wrap-anywhere">{text}</p>}
      </li>
    ))}
  </ul>
)
