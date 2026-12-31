import { useId, useState } from 'react'
import { DEFAULT_LIMITS, expect, MAX_TIMES } from '../../src/comparisons.js'
import { DEFAULT_TIMES, missingLabel, type TestCandidate, type TestPlan } from '../../src/suggestion-tests.js'
import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { startTest, useNow, useTestPlan } from '@/lib/api'
import { expectedLabel } from '@/lib/comparisons-view'
import { navigate } from '@/lib/router'
import { costLabel, whenLabel } from '@/lib/task-view'
import { LimitsForm } from '@/pages/comparisons'

export function TestSuggestionPage({ id }: { id: number }) {
  const { data, error } = useTestPlan(id)
  if (data) return <TestForm plan={data} />
  if (!error) return <Loading />
  return (
    <>
      <PageHeader title="This can't be tested" above={<BackLink href="/results/problems" label="Recurring problems" />} />
      <Alert variant="destructive">
        <AlertTitle>There is nothing to test</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    </>
  )
}

const picksOf = (candidates: TestCandidate[]) => candidates.filter(({ isPicked }) => isPicked).map(({ id }) => id)

/** Which past tasks, how often, and what that will probably cost. Nothing starts before the button. */
export function TestForm({ plan: { improvement, problem, had, fine } }: { plan: TestPlan }) {
  const field = useId()
  const [picked, setPicked] = useState(() => new Set([...picksOf(had), ...picksOf(fine)]))
  const [times, setTimes] = useState(String(DEFAULT_TIMES))
  const count = Number(times)
  const isCount = Number.isInteger(count) && count >= 1 && count <= MAX_TIMES
  const tasks = [...had, ...fine].filter((one) => picked.has(one.id))
  const once = expect(tasks, 2)
  const missing = missingLabel(had.length, fine.length)
  const pick = (id: number, is: boolean) => setPicked((before) => new Set(is ? [...before, id] : [...before].filter((other) => other !== id)))
  const start = async (limits: typeof DEFAULT_LIMITS) => {
    if (!isCount) throw new Error(`Each task can run 1 to ${MAX_TIMES} times`)
    if (!had.some((one) => picked.has(one.id))) throw new Error('Pick at least one task that had the problem')
    navigate(`/comparisons/${(await startTest(improvement.id, { version: improvement.version!, tasks: tasks.map(({ id }) => id), times: count, limits })).id}`)
  }
  return (
    <>
      <PageHeader title="Test the change on past tasks" above={<BackLink href={`/results/problems/${problem.id}`} label={problem.name} />}>
        Your factory does each task again, with and without the change. Then one agent judges the result, and another one looks whether the problem came up. Neither knows which factory it was.
      </PageHeader>
      {had.length === 0 ? (
        <Alert>
          <AlertTitle>No task to test it on yet</AlertTitle>
          <AlertDescription>A test needs a finished task that had the problem, with its pull request merged. None of those that had it can be done again.</AlertDescription>
        </Alert>
      ) : (
        <>
          {missing && (
            <Alert variant="changes">
              <AlertTitle>There are few tasks for this</AlertTitle>
              <AlertDescription>{missing} You can start anyway.</AlertDescription>
            </Alert>
          )}
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
            <Candidates title="They had the problem" about="They show whether it comes up less. A task that the agent didn't read about for its suggestion says more." candidates={had} picked={picked} onPick={pick} />
            <Candidates title="They went without it" about="They show whether the change does harm elsewhere." candidates={fine} picked={picked} onPick={pick} />
          </div>
          <LimitsForm action="Start the test" onSend={start} limits={DEFAULT_LIMITS}>
            <Field>
              <FieldLabel htmlFor={field}>How often each task runs on each factory</FieldLabel>
              <Input id={field} type="number" min={1} max={MAX_TIMES} step={1} required className="w-28" value={times} onChange={(event) => setTimes(event.target.value)} />
              <FieldDescription>
                {isCount && `That is ${tasks.length * 2 * count} runs. `}
                {isCount && tasks.length > 0 && (once ? `They will probably take ${expectedLabel({ ...once, usd: once.usd * count, ms: once.ms * count })}. The two agents that look at each result come on top. ` : 'What they will cost is not known, because no cost is known for these tasks. ')}
                You can run more later.
              </FieldDescription>
            </Field>
          </LimitsForm>
        </>
      )}
    </>
  )
}

const FIRST = 6

function Candidates({ title, about, candidates, picked, onPick }: { title: string; about: string; candidates: TestCandidate[]; picked: ReadonlySet<number>; onPick: (id: number, is: boolean) => void }) {
  const id = useId()
  const now = useNow(60_000)
  const [hasAll, setAll] = useState(false)
  const shown = hasAll ? candidates : candidates.slice(0, FIRST)
  return (
    <section aria-label={title} className="flex min-w-0 flex-col items-start gap-3 text-sm">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">
          {title} <span className="font-normal text-muted-foreground">({candidates.filter((one) => picked.has(one.id)).length} of {candidates.length} picked)</span>
        </h2>
        <p className="text-muted-foreground">{about}</p>
      </div>
      {candidates.length === 0 && <p>None of your finished tasks fits.</p>}
      {candidates.length > 0 && (
        <ul className="flex w-full flex-col divide-y rounded-md bg-muted/50 px-3">
          {shown.map((one) => (
            <li key={one.id} className="py-3">
              <Field orientation="horizontal" className="items-start">
                <Checkbox id={`${id}-${one.id}`} checked={picked.has(one.id)} onCheckedChange={(is) => onPick(one.id, is === true)} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <FieldLabel htmlFor={`${id}-${one.id}`} className="wrap-anywhere">
                    {one.title}
                  </FieldLabel>
                  <span className="text-xs wrap-anywhere text-muted-foreground">{aboutCandidate(one, now)}</span>
                  {one.isKnown && <span className="text-xs text-changes">The agent read about it for the suggestion</span>}
                </div>
              </Field>
            </li>
          ))}
        </ul>
      )}
      {shown.length < candidates.length && (
        <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
          Show all {candidates.length}
        </Button>
      )}
    </section>
  )
}

const aboutCandidate = ({ repo, endedAt, usd, setbacks }: TestCandidate, now: Date): string =>
  [repo, `merged ${whenLabel(endedAt, now)}`, usd === undefined ? 'cost not known' : costLabel({ usd, tokens: 0 }), setbacks === 0 ? 'nothing went wrong' : setbacks === 1 ? '1 setback' : `${setbacks} setbacks`].join(' · ')
