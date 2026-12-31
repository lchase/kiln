import { useId, useMemo, useState, type FormEvent } from 'react'
import { outcomeOf, verdictOf, type TaskScore, type Verdict } from '../../src/compare.js'
import { DEFAULT_LIMITS, isOver, MAX_TIMES, runsIn, type ComparisonLimits, type ComparisonNow, type ComparisonPreview, type ComparisonRun } from '../../src/comparisons.js'
import type { FactoryChange } from '../../src/factory/changes.js'
import { FileChanges } from '@/components/changes'
import { Bars } from '@/components/chart'
import { FactoryFields } from '@/components/factory-fields'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { adoptFactory, changeComparison, diffOfSetups, previewComparison, runMore, ShownKind, startComparison, useAdoption, useChanges, useComparisons, useSets, useShown, type PickedFactory } from '@/lib/api'
import { ALWAYS, barsOf, cameUpLabel, expectedLabel, FREE, measuredLabel, MEASURES, namesOf, progressLabel, runLabel, scoreLabel, setupLabel, SETUP_NAMES, STATUS, testLabel, verdictLabel } from '@/lib/comparisons-view'
import { Link, navigate } from '@/lib/router'
import { costLabel, waitLabel } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** Asks which two factories, and shows what that means before anything starts. */
export function ComparePage({ set: id }: { set: number }) {
  const { data, error } = useSets()
  const set = data?.sets.find((one) => one.id === id)
  const [picked, setPicked] = useState<[PickedFactory, PickedFactory]>([{}, { folder: '' }])
  const [preview, setPreview] = useState<ComparisonPreview>()
  const [problem, setProblem] = useState<string>()
  const [isLooking, setLooking] = useState(false)
  const change = (index: number, next: PickedFactory) => {
    setPreview(undefined)
    setPicked([index === 0 ? next : picked[0], index === 1 ? next : picked[1]])
  }
  const look = async (event: FormEvent) => {
    event.preventDefault()
    setLooking(true)
    setProblem(undefined)
    try {
      setPreview(await previewComparison(id, picked))
    } catch (err) {
      setProblem((err as Error).message)
    }
    setLooking(false)
  }
  return (
    <>
      <PageHeader title="Compare two factories" above={<BackLink href={`/sets/${id}`} label={set?.name ?? 'Task set'} />}>
        Both do every task of the set. Then an agent judges each result without knowing which factory made it.
      </PageHeader>
      {error && <Failed title="The set couldn't be loaded" text={error} />}
      <form onSubmit={(event) => void look(event)} className="flex flex-col items-start gap-5">
        <div className="grid w-full gap-4 lg:grid-cols-2">
          {SETUP_NAMES.map((name, index) => (
            <section key={name} aria-label={name} className="flex flex-col gap-4 rounded-md bg-muted/50 p-4">
              <h2 className="text-base font-semibold">{name}</h2>
              <FactoryFields label={name} picked={picked[index]!} onPick={(next) => change(index, next)} />
            </section>
          ))}
        </div>
        {problem && <Failed title="These two can't be compared" text={problem} />}
        {!preview && (
          <Button type="submit" disabled={isLooking}>
            {isLooking ? 'Looking' : 'Show the difference'}
          </Button>
        )}
      </form>
      {preview && set && <Preview preview={preview} tasks={set.tasks.length} onStart={async (times, limits) => navigate(`/comparisons/${(await startComparison(id, picked, times, limits)).id}`)} />}
    </>
  )
}

export function Preview({ preview, tasks, onStart }: { preview: ComparisonPreview; tasks: number; onStart: (times: number, limits: ComparisonLimits) => Promise<unknown> }) {
  const id = useId()
  const [times, setTimes] = useState('3')
  const count = Number(times)
  const isCount = Number.isInteger(count) && count >= 1 && count <= MAX_TIMES
  const { once } = preview
  return (
    <>
      <section className="flex flex-col gap-3 text-sm">
        <h2 className="text-base font-semibold">What is different in the second</h2>
        <Changes changes={preview.changes} />
        <Fold title={<span className="text-muted-foreground">{preview.files.length === 1 ? 'The changed file' : `The ${preview.files.length} changed files`}</span>}>
          <div className="pt-3">
            <FileChanges files={preview.files} diffOf={(file) => diffOfSetups(preview.setups, file)} version={0} rest="The two folders have all of it." />
          </div>
        </Fold>
      </section>
      <LimitsForm action="Start" onSend={(limits) => (isCount ? onStart(count, limits) : Promise.reject(new Error(`Each task can run 1 to ${MAX_TIMES} times`)))} limits={DEFAULT_LIMITS}>
        <Field>
          <FieldLabel htmlFor={`${id}-times`}>How often each task runs on each factory</FieldLabel>
          <Input id={`${id}-times`} type="number" min={1} max={MAX_TIMES} step={1} required className="w-28" value={times} onChange={(event) => setTimes(event.target.value)} />
          <FieldDescription>
            {isCount && `That is ${runsIn({ tasks: Array.from({ length: tasks }), times: count })} runs. `}
            {isCount && once ? `They will probably take ${expectedLabel({ ...once, usd: once.usd * count, ms: once.ms * count })}. Judging the results comes on top.` : isCount && 'What they will cost is not known, because no cost is known for these tasks.'} The same task can go well once and badly the next time, so
            once is seldom enough.
          </FieldDescription>
        </Field>
      </LimitsForm>
    </>
  )
}

export function LimitsForm({ limits, action, onSend, children }: { limits: ComparisonLimits; action: string; onSend: (limits: ComparisonLimits) => Promise<unknown>; children?: React.ReactNode }) {
  const id = useId()
  const [weekly, setWeekly] = useState(String(Math.round(limits.weekly * 100)))
  const [usd, setUsd] = useState(limits.usdPerDay === undefined ? '' : String(limits.usdPerDay))
  const [isSending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const send = async (event: FormEvent) => {
    event.preventDefault()
    setSending(true)
    setProblem(undefined)
    try {
      await onSend({ weekly: Number(weekly) / 100, ...(usd.trim() === '' ? {} : { usdPerDay: Number(usd) }) })
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  return (
    <form onSubmit={(event) => void send(event)} className="flex max-w-2xl flex-col items-start gap-5 text-sm">
      <FieldGroup>
        {children}
        <Field>
          <FieldLabel htmlFor={`${id}-weekly`}>Stop when this much of your weekly Claude limit is used, in percent</FieldLabel>
          <Input id={`${id}-weekly`} type="number" min={1} max={100} step={1} required className="w-28" value={weekly} onChange={(event) => setWeekly(event.target.value)} />
          <FieldDescription>What your own tasks used counts too. It goes on by itself after the limit resets.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-usd`}>Most dollars on one day</FieldLabel>
          <Input id={`${id}-usd`} type="number" min={0.01} step="any" className="w-28" placeholder="No limit" value={usd} onChange={(event) => setUsd(event.target.value)} />
          <FieldDescription>It goes on by itself the next day. Runs that already started go on to their end, so it can be a bit more.</FieldDescription>
        </Field>
      </FieldGroup>
      {problem && <Failed title="That didn't work" text={problem} />}
      <Button type="submit" disabled={isSending}>
        {isSending ? 'One moment' : action}
      </Button>
    </form>
  )
}

export function ComparisonPage({ id }: { id: number }) {
  const { data, error } = useComparisons()
  const comparison = data?.comparisons.find((one) => one.id === id)
  if (comparison) return <ComparisonView comparison={comparison} />
  if (!data && !error) return <Loading />
  return (
    <>
      <PageHeader title="There is no such comparison" above={<BackLink href="/sets" label="Task sets" />} />
      {error && <Failed title="The comparisons couldn't be loaded" text={error} />}
    </>
  )
}

export function ComparisonView({ comparison }: { comparison: ComparisonNow }) {
  const { id, set, setups, times, runs, status, stopped, waitsFor, limits, spent, left, test } = comparison
  const verdict = useMemo(() => verdictOf(comparison), [comparison])
  const { success, usd, free } = verdict
  const better = test ? (outcomeOf(verdict) === 'helps' ? 1 : undefined) : verdict.better
  const names = namesOf(comparison)
  const [problem, setProblem] = useState<string>()
  const [isChanging, setChanging] = useState(false)
  const act = async (what: 'stop' | 'go-on') => {
    setProblem(undefined)
    try {
      await changeComparison(id, what)
    } catch (err) {
      setProblem((err as Error).message)
    }
  }
  return (
    <>
      <PageHeader
        title={set.name}
        above={test ? <BackLink href={`/results/problems/${test.problem.id}`} label={test.problem.name} /> : <BackLink href={`/sets/${set.id}`} label="Task set" />}
        actions={
          status === 'done' ? (
            times < MAX_TIMES && (
              <Button variant="outline" onClick={() => setChanging(!isChanging)} aria-expanded={isChanging}>
                Run more
              </Button>
            )
          ) : (
            <>
              <Button variant="ghost" onClick={() => setChanging(!isChanging)} aria-expanded={isChanging}>
                Change the limits
              </Button>
              {status === 'stopped' ? <Button onClick={() => void act('go-on')}>Go on</Button> : <Button variant="outline" onClick={() => void act('stop')}>Stop</Button>}
            </>
          )
        }
      >
        <Badge variant={STATUS[status].tone}>{STATUS[status].label}</Badge>
        <span>{progressLabel(comparison)}</span>
        <span>{costLabel(spent)} {status === 'done' ? 'in total' : 'so far'}</span>
        {left && status !== 'done' && <span>still to come: {expectedLabel(left)}</span>}
      </PageHeader>
      <Progress value={(runs.filter(isOver).length / runsIn(comparison)) * 100} aria-label={progressLabel(comparison)} className="h-1" />
      {problem && <Failed title="That didn't work" text={problem} />}
      {stopped && status === 'stopped' && (
        <Alert variant={stopped.reason ? 'destructive' : 'default'}>
          <AlertTitle>{stopped.reason ? 'Stopped before the others start' : 'You stopped it'}</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap wrap-anywhere">{stopped.reason ?? 'Nothing new starts until you go on. Finished runs stay.'}</AlertDescription>
        </Alert>
      )}
      {waitsFor && (
        <Alert variant="changes">
          <AlertTitle>Nothing new starts for now</AlertTitle>
          <AlertDescription>{waitsFor}. It goes on by itself, or when you change the limits.</AlertDescription>
        </Alert>
      )}
      {isChanging && status === 'done' && <MoreForm comparison={comparison} needed={test ? free?.timesNeeded : success?.timesNeeded ?? usd?.timesNeeded} onDone={() => setChanging(false)} />}
      {isChanging && status !== 'done' && (
        <LimitsForm
          limits={limits}
          action={status === 'stopped' ? 'Save and go on' : 'Save'}
          onSend={async (next) => {
            await changeComparison(id, 'go-on', next)
            setChanging(false)
          }}
        />
      )}
      <VerdictSection comparison={comparison} verdict={verdict} />
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">By task</h2>
        <TaskTable comparison={comparison} tasks={verdict.tasks} />
      </section>
      <section className="flex flex-col gap-3 text-sm">
        <h2 className="text-base font-semibold">The two factories</h2>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50">
          {([0, 1] as const).map((index) => (
            <li key={index} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4">
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                <span className="font-semibold">{names[index]}</span>
                <span className="text-xs wrap-anywhere text-muted-foreground">{test ? TEST_ABOUT[index] : setupLabel(setups[index])}</span>
              </div>
              {!test && <Adopt id={id} index={index} name={names[index]} isBetter={status === 'done' && better === index} />}
              {test && index === 1 && (
                <Button asChild variant={status === 'done' && better === 1 ? 'default' : 'outline'}>
                  <Link href={`/results/problems/${test.problem.id}`}>Decide about it</Link>
                </Button>
              )}
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">{test ? 'What the change does:' : 'What is different in the second:'}</p>
        <Changes changes={comparison.changes} />
      </section>
    </>
  )
}

const TEST_ABOUT = ['Your factory as it was when the suggestion was written', 'The same factory with the suggested change'] as const

function VerdictSection({ comparison, verdict }: { comparison: ComparisonNow; verdict: Verdict }) {
  const isTest = comparison.test !== undefined
  if (!verdict.success && !verdict.usd) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{isTest ? 'Whether the change helps' : 'Which one did better'}</h2>
      <p className="max-w-[80ch] text-sm">{(isTest ? testLabel : verdictLabel)(verdict, comparison.status === 'done')}</p>
      <div className={cn('grid grid-cols-[minmax(0,1fr)] gap-4', isTest ? 'md:grid-cols-2' : 'lg:grid-cols-3')}>
        {(isTest ? [FREE, ...MEASURES] : MEASURES).map((measure) => {
          const measured = verdict[measure.id]
          return (
            measured && (
              <section key={measure.id} aria-label={measure.name} className="flex min-w-0 flex-col gap-4 rounded-md bg-muted/50 p-4">
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-semibold">{measure.name}</h3>
                  <p className="text-xs text-muted-foreground">{measure.about}</p>
                </div>
                <Bars names={measure.names} bars={barsOf(measure, measured, namesOf(comparison))} />
                <p className="text-sm">{measuredLabel(measure, measured, comparison.times, isTest)}</p>
              </section>
            )
          )
        })}
      </div>
    </section>
  )
}

/** Every cell opens the runs behind it. */
function TaskTable({ comparison, tasks }: { comparison: ComparisonNow; tasks: TaskScore[] }) {
  const { id, test, runs } = comparison
  const names = namesOf(comparison)
  return (
    <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
      {tasks.map((score) => (
        <li key={score.task.id} className="grid items-start gap-x-6 gap-y-3 p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-1">
            <Link href={`/tasks/${score.task.id}`} className="font-semibold wrap-anywhere hover:underline">
              {score.task.title}
            </Link>
            <span className="text-xs text-muted-foreground">
              started from <span className="font-mono">{score.task.start.slice(0, 7)}</span>
            </span>
            {test && <span className="text-xs text-muted-foreground">{test.had.includes(score.task.id) ? 'Had the problem when it was yours' : 'Went without the problem when it was yours'}</span>}
            {score.always && <span className="text-xs text-changes">{ALWAYS[score.always]}</span>}
          </div>
          {([0, 1] as const).map((setup) => (
            <Link key={setup} href={`/comparisons/${id}/tasks/${score.task.id}`} className="flex min-w-0 flex-col gap-1 rounded-sm hover:underline">
              <span className="text-xs text-muted-foreground">{names[setup]}</span>
              {test && <span>{cameUpLabel(runs.filter((run) => run.task === score.task.id && run.setup === setup))}</span>}
              <span>{scoreLabel(score, setup)}</span>
              {score.usd[setup] !== undefined && <span className="font-mono text-xs tabular-nums">{costLabel({ usd: score.usd[setup], tokens: 0 })} a run</span>}
            </Link>
          ))}
        </li>
      ))}
    </ul>
  )
}

/** The runs of one task on both factories, and their changes side by side. */
export function ComparedTaskPage({ id, task: taskId }: { id: number; task: number }) {
  const { data, error } = useComparisons()
  const comparison = data?.comparisons.find((one) => one.id === id)
  const task = comparison?.tasks.find((one) => one.id === taskId)
  if (comparison && task) return <ComparedTask comparison={comparison} task={task} />
  if (!data && !error) return <Loading />
  return (
    <>
      <PageHeader title="There is no such task in this comparison" above={<BackLink href={`/comparisons/${id}`} label="Comparison" />} />
      {error && <Failed title="The comparisons couldn't be loaded" text={error} />}
    </>
  )
}

export function ComparedTask({ comparison, task }: { comparison: ComparisonNow; task: ComparisonNow['tasks'][number] }) {
  return (
    <>
      <PageHeader title={task.title} above={<BackLink href={`/comparisons/${comparison.id}`} label="Comparison" />}>
        <span>{task.repo}</span>
        <Link href={`/tasks/${task.id}`} className="underline underline-offset-4">
          Your task, with what was merged
        </Link>
      </PageHeader>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        {([0, 1] as const).map((setup) => (
          <SideOf key={setup} name={namesOf(comparison)[setup]} times={comparison.times} runs={comparison.runs.filter((run) => run.task === task.id && run.setup === setup)} />
        ))}
      </div>
    </>
  )
}

function SideOf({ name, times, runs }: { name: string; times: number; runs: ComparisonRun[] }) {
  const [picked, setPicked] = useState<string>()
  const ended = runs.filter(({ state }) => state === 'done')
  const shown = ended.find(({ rerun }) => String(rerun) === picked) ?? ended[0]
  return (
    <section aria-label={name} className="flex min-w-0 flex-col gap-4 rounded-md bg-muted/50 p-4">
      <h2 className="text-base font-semibold">{name}</h2>
      <RunList times={times} runs={runs} />
      {shown && (
        <>
          {ended.length > 1 && <PickFilter label="Changes of" hasAll={false} options={ended.map(({ rerun, time }) => [String(rerun), `Run ${time}`])} wanted={String(shown.rerun)} onChange={setPicked} />}
          <ShownKind.Provider value="reruns">
            <RunChanges key={shown.rerun} rerun={shown.rerun} time={shown.time} />
          </ShownKind.Provider>
        </>
      )}
    </section>
  )
}

function RunChanges({ rerun, time }: { rerun: number; time: number }) {
  const { data, error } = useChanges(rerun, 0)
  const { diffOf } = useShown()
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <h3 className="font-semibold">What run {time} changed</h3>
      {error && <Failed title="The changes couldn't be loaded" text={error} />}
      {data?.files.length === 0 && <p className="text-muted-foreground">Nothing.</p>}
      {data && <FileChanges files={data.files} diffOf={(file) => diffOf(rerun, file)} version={0} rest="The page of the run has more about it." />}
    </div>
  )
}

function RunList({ times, runs }: { times: number; runs: ComparisonRun[] }) {
  const missing = times - runs.length
  return (
    <ul className="flex flex-col gap-3 text-sm">
      {runs.map((run) => {
        const { label, tone } = runLabel(run)
        const why = run.judgment?.state === 'done' || run.judgment?.state === 'failed' ? run.judgment.reason : run.state === 'failed' ? run.reason : undefined
        const seen = run.judgment?.state === 'done' ? run.judgment.problem : undefined
        return (
          <li key={run.rerun} className="flex min-w-0 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={`/reruns/${run.rerun}`} className="underline underline-offset-4">
                Run {run.time}
              </Link>
              <Badge variant={tone}>{label}</Badge>
              <span className="font-mono text-xs tabular-nums">{costLabel(run.usage)}</span>
              {run.totalMs !== undefined && <span className="font-mono text-xs tabular-nums">{waitLabel(run.totalMs)}</span>}
              {run.questions > 0 && <span className="text-xs text-muted-foreground">{run.questions === 1 ? 'Decided 1 question itself' : `Decided ${run.questions} questions itself`}</span>}
            </span>
            {why && <p className="max-w-[80ch] wrap-anywhere text-muted-foreground">{why}</p>}
            {seen && <p className="max-w-[80ch] wrap-anywhere text-muted-foreground"><span className="text-foreground">{seen.cameUp ? 'The problem came up.' : "The problem didn't come up."}</span> {seen.reason}</p>}
          </li>
        )
      })}
      {missing > 0 && <li className="text-muted-foreground">{missing === 1 ? '1 run is still to come' : `${missing} runs are still to come`}</li>}
    </ul>
  )
}

/** Shows what would change in your folder, before anything does. */
function Adopt({ id, index, name, isBetter }: { id: number; index: 0 | 1; name: string; isBetter: boolean }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant={isBetter ? 'default' : 'outline'} aria-label={`Use this factory: ${name}`}>
          Use this factory
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>Use this factory: {name}</SheetTitle>
          <SheetDescription>Kiln puts its files in your factory folder. New tasks then start on it.</SheetDescription>
        </SheetHeader>
        <Adoption id={id} index={index} />
      </SheetContent>
    </Sheet>
  )
}

function Adoption({ id, index }: { id: number; index: 0 | 1 }) {
  const { data, error } = useAdoption(id, index)
  const [problem, setProblem] = useState<string>()
  const [step, setStep] = useState<'asking' | 'busy' | 'done'>('asking')
  if (!data) return <div className="px-4">{error ? <Failed title="Kiln can't use it" text={error} /> : <Loading />}</div>
  const { setup, yours, changes, files } = data
  if (files.length === 0) return <p className="px-4 text-sm">Your factory folder is like this already.</p>
  const adopt = async () => {
    setProblem(undefined)
    setStep('busy')
    try {
      await adoptFactory(id, index, yours.version)
      setStep('done')
    } catch (err) {
      setProblem((err as Error).message)
      setStep('asking')
    }
  }
  if (step === 'done') {
    return (
      <p className="px-4 text-sm wrap-anywhere">
        {yours.folder} now has these files. If you keep it in git, commit them there.
      </p>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-5 px-4 pb-6 text-sm">
      <div className="flex flex-col gap-2">
        <p className="wrap-anywhere">This changes in {yours.folder}:</p>
        <Changes changes={changes} />
      </div>
      <FileChanges files={files} diffOf={(file) => diffOfSetups([yours, setup], file)} version={0} rest="The whole file is replaced." />
      <p className="text-muted-foreground">Changes that you made to your factory since the comparison started are undone by this, so look at the files. Files that Kiln doesn't read stay. Kiln keeps a copy of your factory as it is now, as version {yours.version.slice(0, 7)}.</p>
      {problem && <Failed title="Nothing was changed" text={problem} />}
      <Button disabled={step === 'busy'} onClick={() => void adopt()}>
        {step === 'busy' ? 'One moment' : 'Use it in my factory folder'}
      </Button>
    </div>
  )
}

function MoreForm({ comparison: { id, times, tasks }, needed, onDone }: { comparison: ComparisonNow; needed?: number; onDone: () => void }) {
  const field = useId()
  const [text, setText] = useState(String(Math.min(MAX_TIMES, needed ?? times + 1)))
  const [problem, setProblem] = useState<string>()
  const count = Number(text)
  const send = async (event: FormEvent) => {
    event.preventDefault()
    setProblem(undefined)
    try {
      await runMore(id, count)
      onDone()
    } catch (err) {
      setProblem((err as Error).message)
    }
  }
  return (
    <form onSubmit={(event) => void send(event)} className="flex max-w-2xl flex-col items-start gap-5 text-sm">
      <Field>
        <FieldLabel htmlFor={field}>How often each task runs on each factory, with the {times} that {times === 1 ? 'is' : 'are'} done</FieldLabel>
        <Input id={field} type="number" min={times + 1} max={MAX_TIMES} step={1} required className="w-28" value={text} onChange={(event) => setText(event.target.value)} />
        {count > times && count <= MAX_TIMES && <FieldDescription>That is {(count - times) * tasks.length * 2} more runs, within the same limits.</FieldDescription>}
      </Field>
      {problem && <Failed title="That didn't work" text={problem} />}
      <Button type="submit">Run them</Button>
    </form>
  )
}

function Changes({ changes }: { changes: FactoryChange[] }) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
      {changes.map(({ text }) => (
        <li key={text} className="wrap-anywhere">
          {text}
        </li>
      ))}
    </ul>
  )
}

const Failed = ({ title, text }: { title: string; text: string }) => (
  <Alert variant="destructive">
    <AlertTitle>{title}</AlertTitle>
    <AlertDescription className="whitespace-pre-wrap wrap-anywhere">{text}</AlertDescription>
  </Alert>
)
