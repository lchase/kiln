import { useId, useState } from 'react'
import type { ProblemDetails, ProblemsNow, ShownProblem } from '../../src/problems.js'
import { Fold } from '@/components/fold'
import { Answer, ImprovementSection } from '@/components/improvement'
import { Loading } from '@/components/loading'
import { NameForm } from '@/components/name-form'
import { BackLink, PageHeader } from '@/components/page-header'
import { Troubles } from '@/components/troubles'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { groupSetbacks, moveFindings, nameProblem, setNoProblem, useNow, useProblem, useProblems } from '@/lib/api'
import { aboutProblem, effectLabel, FOLDS, groupedLabel, noPatternLabel } from '@/lib/problems-view'
import { Link } from '@/lib/router'
import { aboutSetback, KIND_NAMES } from '@/lib/setbacks-view'
import { costLabel, whenLabel } from '@/lib/task-view'
import { useAct } from '@/lib/use-act'

export function ProblemsPage() {
  const { data, error } = useProblems()
  return (
    <>
      <PageHeader title="Recurring problems" above={<BackLink href="/results" label="Results" />} actions={data && <GroupButton now={data} />}>
        What went wrong for the same reason, the most expensive first.
      </PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The problems couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && <Loading />}
      {data && <ProblemList all={data} />}
    </>
  )
}

function GroupButton({ now: { left, grouping } }: { now: ProblemsNow }) {
  const { isBusy, problem, act } = useAct()
  const isRunning = grouping?.state === 'running'
  if (left === 0 && !isRunning) return null
  return (
    <div className="flex flex-col items-end gap-1">
      <Button disabled={isBusy || isRunning} onClick={() => void act(groupSetbacks)}>
        {isRunning ? 'Grouping' : `Group ${left} new ${left === 1 ? 'finding' : 'findings'}`}
      </Button>
      {problem && <span role="alert" className="text-xs text-destructive">{problem}</span>}
    </div>
  )
}

export function ProblemList({ all }: { all: ProblemsNow }) {
  const now = useNow(60_000)
  const { problems, left, grouping, waitsFor, taken = [] } = all
  const often = problems.filter(({ standing }) => standing === 'often')
  const none = noPatternLabel(all)
  const last = groupedLabel(all, now)
  return (
    <>
      {grouping?.state === 'running' && (
        <Alert variant={waitsFor ? 'changes' : 'default'}>
          <AlertTitle>{waitsFor ? 'The grouping waits' : 'An agent reads what went wrong'}</AlertTitle>
          <AlertDescription>{waitsFor ? `${waitsFor}. It goes on by itself.` : `It has ${left === 1 ? '1 finding' : `${left} findings`} left. You can leave this page.`}</AlertDescription>
        </Alert>
      )}
      {grouping?.state === 'failed' && (
        <Alert variant="destructive">
          <AlertTitle>The grouping failed</AlertTitle>
          <AlertDescription className="wrap-anywhere">{grouping.problem} What was grouped before that is kept.</AlertDescription>
        </Alert>
      )}
      {none && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No pattern to see yet</EmptyTitle>
            <EmptyDescription>{none}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {often.length > 0 && <Problems label="Recurring problems" problems={often} now={now} />}
      {FOLDS.map(([standing, title, about]) => {
        const some = problems.filter((problem) => problem.standing === standing)
        return (
          some.length > 0 && (
            <Fold key={standing} title={`${title} (${some.length})`}>
              <div className="flex flex-col gap-3 pt-3">
                <p className="text-muted-foreground">{about}</p>
                <Problems label={title} problems={some} now={now} />
              </div>
            </Fold>
          )
        )
      })}
      {taken.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">What you changed against them</h2>
          <ul aria-label="Changes that you took over" className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
            {taken.map((one) => (
              <li key={one.improvement} className="flex min-w-0 flex-col gap-1 p-4">
                <Link href={`/results/problems/${one.problem.id}`} className="self-start font-semibold wrap-anywhere hover:underline">
                  {one.problem.name}
                </Link>
                <p className="max-w-[80ch]">{effectLabel(one)}</p>
                <p className="text-xs text-muted-foreground">
                  Taken over {whenLabel(one.taken.at, now)}
                  {one.taken.out && `, taken out again ${whenLabel(one.taken.out.at, now)}`}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {last && <p className="text-xs text-muted-foreground">{last}</p>}
    </>
  )
}

function Problems({ label, problems, now }: { label: string; problems: ShownProblem[]; now: Date }) {
  const top = Math.max(...problems.map(({ usage }) => usage?.usd ?? 0))
  return (
    <ul aria-label={label} className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
      {problems.map((problem) => (
        <li key={problem.id} className="grid gap-x-6 gap-y-2 p-4 md:grid-cols-[minmax(0,1fr)_10rem]">
          <div className="flex min-w-0 flex-col gap-1">
            <Link href={`/results/problems/${problem.id}`} className="self-start font-semibold wrap-anywhere hover:underline">
              {problem.name}
            </Link>
            {problem.description && <p className="max-w-[80ch] wrap-anywhere">{problem.description}</p>}
            <p className="text-xs text-muted-foreground">{aboutProblem(problem, now)}</p>
          </div>
          {problem.usage && (
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold tabular-nums md:text-right">{costLabel(problem.usage)}</span>
              {top > 0 && problems.length > 1 && <span aria-hidden className="h-1.5 rounded-full bg-chart-usual" style={{ width: `${((problem.usage.usd ?? 0) / top) * 100}%` }} />}
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

export function ProblemPage({ id }: { id: number }) {
  const { data, error } = useProblem(id)
  if (error) {
    return (
      <>
        <BackLink href="/results/problems" label="Recurring problems" />
        <Alert variant="destructive">
          <AlertTitle>The problem couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </>
    )
  }
  return data ? <Problem details={data} /> : <Loading />
}

export function Problem({ details: { problem, findings, others, improvement, earlier = [] } }: { details: ProblemDetails }) {
  const now = useNow(60_000)
  const [isNaming, setNaming] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const { isBusy, problem: refused, act } = useAct()
  const { id, name, description, isNone, usage } = problem
  // Another tab, or a new grouping, may have changed what is here.
  const wanted = findings.filter(({ key }) => picked.has(key)).map(({ key }) => key)
  return (
    <>
      <PageHeader
        title={name}
        above={<BackLink href="/results/problems" label="Recurring problems" />}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setNaming(!isNaming)}>
              Rename
            </Button>
            <Button variant="outline" size="sm" disabled={isBusy} onClick={() => void act(() => setNoProblem(id, !isNone))}>
              {isNone ? 'It is a problem after all' : 'This is no problem'}
            </Button>
          </>
        }
      >
        {aboutProblem(problem, now)}
        {usage && ` · cost ${costLabel(usage)}`}
      </PageHeader>
      {refused && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{refused}</AlertDescription>
        </Alert>
      )}
      {isNone && (
        <Alert>
          <AlertTitle>You said that this is no problem</AlertTitle>
          <AlertDescription>What is like it still joins it, so that it stays out of the way.</AlertDescription>
        </Alert>
      )}
      {isNaming && (
        <NameForm
          label="Name of the problem"
          name={name}
          action="Save"
          onSave={async (next) => {
            await nameProblem(id, next)
            setNaming(false)
          }}
        />
      )}
      {description && <p className="max-w-[80ch] text-sm wrap-anywhere">{description}</p>}
      <ImprovementSection problem={problem} details={improvement} now={now} />
      {earlier.length > 0 && (
        <Fold title={`Earlier changes that you took over (${earlier.length})`}>
          <ul className="flex flex-col gap-8 pt-4">
            {earlier.map((details) => (
              <li key={details.improvement.id} className="flex min-w-0 flex-col gap-4">
                <Answer details={details} now={now} />
              </li>
            ))}
          </ul>
        </Fold>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">What belongs to it</h2>
        <p className="text-sm text-muted-foreground">Tick what doesn't belong here, to give it a problem of its own or put it in another one. Kiln keeps to that.</p>
        <Findings findings={findings} picked={picked} onPick={setPicked} now={now} />
        {wanted.length > 0 && <MoveForm key={wanted.length === findings.length ? 'all' : 'some'} id={id} findings={wanted} isAll={wanted.length === findings.length} others={others} onMoved={() => setPicked(new Set())} />}
      </section>
    </>
  )
}

function Findings({ findings, picked, onPick, now }: Pick<ProblemDetails, 'findings'> & { picked: ReadonlySet<string>; onPick: (picked: ReadonlySet<string>) => void; now: Date }) {
  const field = useId()
  return (
    <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
      {findings.map(({ key, setback, trouble, usage, waitedMs, by }) => {
        const troubles = trouble ? [] : setback.troubles
        return (
          <li key={key} className="flex min-w-0 items-start gap-3 p-4">
            <Checkbox id={`${field}-${key}`} className="mt-0.5" checked={picked.has(key)} onCheckedChange={(is) => onPick(new Set(is === true ? [...picked, key] : [...picked].filter((other) => other !== key)))} />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <label htmlFor={`${field}-${key}`} className="line-clamp-4 max-w-[80ch] whitespace-pre-line wrap-anywhere">
                {trouble?.text ?? setback.reason}
              </label>
              {trouble?.place && <span className="font-mono text-xs wrap-anywhere text-muted-foreground">{trouble.place}</span>}
              {troubles.length > 0 && (
                <Fold title="What it was">
                  <Troubles troubles={troubles} />
                </Fold>
              )}
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Badge variant="outline">{KIND_NAMES[setback.kind]}</Badge>
                <Link href={`/tasks/${setback.task}`} className="min-w-0 wrap-anywhere hover:underline">
                  {setback.title}
                </Link>
              </span>
              <p className="text-xs wrap-anywhere text-muted-foreground">
                {aboutSetback({ ...setback, version: undefined, usage, waitedMs })} · {whenLabel(setback.at, now)}
                {by && ` · put here by ${by}`}
              </p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

const NEW = 'new'

function MoveForm({ id, findings, isAll, others, onMoved }: { id: number; findings: string[]; isAll: boolean; others: ProblemDetails['others']; onMoved: () => void }) {
  const field = useId()
  // All of it would only get another name in a problem of its own.
  const [to, setTo] = useState(isAll ? '' : NEW)
  const { isBusy, problem, act } = useAct()
  const count = findings.length === 1 ? '1 finding' : `${findings.length} findings`
  if (isAll && others.length === 0) return <p className="text-sm text-muted-foreground">There is no other problem to put all of them in. Leave some here to give the rest a problem of its own.</p>
  return (
    <section aria-label={`Move ${count}`} className="sticky bottom-0 flex flex-col gap-4 border-t bg-background py-4 *:max-w-xl">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={field}>{isAll ? 'Put all of it in' : `Put ${count} in`}</FieldLabel>
          <Select value={to} onValueChange={setTo}>
            <SelectTrigger id={field} className="w-full">
              <SelectValue placeholder="Pick a problem" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {!isAll && <SelectItem value={NEW}>A problem of its own</SelectItem>}
                {others.map((other) => (
                  <SelectItem key={other.id} value={String(other.id)}>
                    {other.name}
                    {other.isNone ? ' (no problem)' : ''}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>
      {to === NEW ? (
        <NameForm
          label="What goes wrong there"
          action="Split off"
          placeholder="Such as: nobody tests the empty list"
          onSave={async (name) => {
            await moveFindings(id, findings, name)
            onMoved()
          }}
        />
      ) : (
        <Button
          variant="outline"
          className="self-start"
          disabled={isBusy || to === ''}
          onClick={() =>
            void act(async () => {
              await moveFindings(id, findings, Number(to))
              onMoved()
            })
          }
        >
          Move
        </Button>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    </section>
  )
}
