import { useId, useState } from 'react'
import type { FactoryVersion } from '../../src/factory-versions.js'
import { resultsOfScorer, type ScoresNow, type ShownScore, type VersionGroup } from '../../src/scores.js'
import { nameLabel } from '../../src/task.js'
import { Bars } from '@/components/chart'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { sayScore, useNow, useScores, useVersions } from '@/lib/api'
import { Link, useQuery } from '@/lib/router'
import { aboutScorer, changeLabel, factsOf, groupsOf, passedLabel, pickScores, placeLabel, scoreBadge, SHOWN, versionBars } from '@/lib/scores-view'
import { costLabel, whenLabel } from '@/lib/task-view'
import { rowsOf } from '@/lib/versions-view'

/** `version` changes with the tasks, to load the factory's versions again. */
export function ScoresPage({ version }: { version: number }) {
  const { data, error } = useScores()
  const versions = useVersions(version)
  const problem = error ?? versions.error
  return (
    <>
      <PageHeader title="Scores">How good finished work is, by what you wrote in your factory's scorers folder. A score changes nothing about a task.</PageHeader>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>The scores couldn't be loaded</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      {(!data || !versions.data) && !problem && <Loading />}
      {data && versions.data && <ScoreList now={data} versions={versions.data.versions} />}
    </>
  )
}

export function ScoreList({ now: { scorers, scores, waitsFor }, versions }: { now: ScoresNow; versions: FactoryVersion[] }) {
  const [scorer, setScorer] = useQuery('scorer')
  const [shown, setShown] = useQuery('shown')
  if (scorers.length === 0 && scores.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>Your factory has no scorers</EmptyTitle>
          <EmptyDescription>Write down what good work looks like in scorers/, in a folder of its own with a scorer.md. An agent then judges finished work by it. FACTORY.md has an example.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  const groups = groupsOf(rowsOf(versions, []))
  const names = [...new Set([...scorers.map(({ name }) => name), ...scores.map((score) => score.scorer.name)])]
  return (
    <>
      {waitsFor && (
        <Alert variant="changes">
          <AlertTitle>No work is scored for now</AlertTitle>
          <AlertDescription>{waitsFor}. It goes on by itself.</AlertDescription>
        </Alert>
      )}
      {scorers.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
          {scorers.map((one) => (
            <ScorerPanel key={one.name} scorer={one} scores={scores} groups={groups} />
          ))}
        </div>
      )}
      {scores.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">The scores</h2>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            {names.length > 1 && <PickFilter label="Scorer" options={names.map((name) => [name, name])} wanted={scorer} onChange={setScorer} />}
            <PickFilter label="Show" options={SHOWN} wanted={shown} onChange={setShown} />
          </div>
          <Scores key={`${scorer} ${shown}`} scores={pickScores(scores, { scorer, shown })} groups={groups} />
        </section>
      )}
    </>
  )
}

function ScorerPanel({ scorer, scores, groups }: { scorer: ScoresNow['scorers'][number]; scores: ShownScore[]; groups: VersionGroup[] }) {
  const results = resultsOfScorer(scorer, scores, groups)
  const change = changeLabel(results)
  return (
    <section aria-label={scorer.name} className="flex min-w-0 flex-col gap-4 rounded-md bg-muted/50 p-4 lg:odd:last:col-span-2">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">{scorer.name}</h2>
        <p className="text-2xl font-semibold">{passedLabel(results)}</p>
        <p className="text-xs text-muted-foreground">{aboutScorer(scorer)}</p>
        {scorer.description && <p className="max-w-[80ch] text-xs text-muted-foreground">{scorer.description}</p>}
      </div>
      {results.versions.length > 0 && <Bars names={{ usual: 'Passed', notable: 'Not passed' }} bars={versionBars(results)} />}
      {change && <p className="text-sm">{change}</p>}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        {factsOf(results).map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** How many show at first. */
const AT_FIRST = 10

function Scores({ scores, groups }: { scores: ShownScore[]; groups: VersionGroup[] }) {
  const now = useNow(60_000)
  const [count, setCount] = useState(AT_FIRST)
  if (scores.length === 0) return <p className="text-sm text-muted-foreground">There is none like this.</p>
  return (
    <>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {scores.slice(0, count).map((score) => (
          <li key={score.id} className="grid items-start gap-x-6 gap-y-3 p-4 md:grid-cols-[minmax(0,1fr)_auto]">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Badge variant={scoreBadge(score).tone}>{scoreBadge(score).label}</Badge>
                <Link href={`/tasks/${score.task}`} className="min-w-0 font-semibold wrap-anywhere hover:underline">
                  {score.title}
                </Link>
              </span>
              {(score.reason ?? score.problem) && <p className="max-w-[80ch] wrap-anywhere">{score.reason ?? score.problem}</p>}
              <p className="text-xs wrap-anywhere text-muted-foreground">
                {[score.scorer.name, placeLabel(score), `factory ${groups.find(({ versions }) => versions.includes(score.version))?.title ?? score.version.slice(0, 7)}`, whenLabel(score.at, now), ...(score.usage ? [costLabel(score.usage)] : [])].join(' · ')}
              </p>
            </div>
            {score.state === 'done' && <YourLabel score={score} />}
          </li>
        ))}
      </ul>
      {count < scores.length && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setCount(scores.length)}>
          Show the other {scores.length - count}
        </Button>
      )}
    </>
  )
}

const NOTHING = 'nothing'

/** What you say about it. The agent's own label is one of the choices, which means that you agree. */
function YourLabel({ score: { id, label, yours, scorer } }: { score: ShownScore }) {
  const field = useId()
  const [problem, setProblem] = useState<string>()
  const say = async (next: string | null) => {
    setProblem(undefined)
    try {
      await sayScore(id, next)
    } catch (err) {
      setProblem((err as Error).message)
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <Field orientation="horizontal" className="w-auto items-center">
        <FieldLabel htmlFor={field} className="flex-none">You say</FieldLabel>
        <Select value={yours ? `=${yours.label}` : NOTHING} onValueChange={(next) => void say(next === NOTHING ? null : next.slice(1))}>
          <SelectTrigger id={field} className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={NOTHING}>Nothing yet</SelectItem>
              {scorer.labels.map(({ value }) => (
                <SelectItem key={value} value={`=${value}`}>
                  {nameLabel(value)}
                  {value === label ? ' (agree)' : ''}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {yours && yours.label !== label && <span className="text-xs text-muted-foreground">The agent said {nameLabel(label!).toLowerCase()}</span>}
      {problem && <span role="alert" className="text-xs text-destructive">{problem}</span>}
    </div>
  )
}
