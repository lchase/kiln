import { useId, useState, type FormEvent } from 'react'
import { DEFAULT_LIMITS, isOver, MAX_TIMES, runsIn, type ComparisonLimits, type ComparisonNow, type ComparisonPreview, type ComparisonRun } from '../../src/comparisons.js'
import type { FactoryChange } from '../../src/factory/changes.js'
import { FileChanges } from '@/components/changes'
import { FactoryFields } from '@/components/factory-fields'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { changeComparison, diffOfSetups, previewComparison, startComparison, useComparisons, useSets, type PickedFactory } from '@/lib/api'
import { expectedLabel, progressLabel, runLabel, setupLabel, STATUS } from '@/lib/comparisons-view'
import { Link, navigate } from '@/lib/router'
import { costLabel, waitLabel } from '@/lib/task-view'

const NAMES = ['First factory', 'Second factory'] as const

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
          {NAMES.map((name, index) => (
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

function LimitsForm({ limits, action, onSend, children }: { limits: ComparisonLimits; action: string; onSend: (limits: ComparisonLimits) => Promise<unknown>; children?: React.ReactNode }) {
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
  const { id, set, setups, tasks, times, runs, status, stopped, waitsFor, limits, spent, left } = comparison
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
        above={<BackLink href={`/sets/${set.id}`} label="Task set" />}
        actions={
          status !== 'done' && (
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
        <span>{costLabel(spent)} so far</span>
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
      <section className="flex flex-col gap-3 text-sm">
        <h2 className="text-base font-semibold">The two factories</h2>
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
          {setups.map((setup, index) => (
            <div key={setup.version} className="contents">
              <dt className="text-muted-foreground">{NAMES[index]}</dt>
              <dd className="wrap-anywhere max-sm:pb-2">{setupLabel(setup)}</dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground">What is different in the second:</p>
        <Changes changes={comparison.changes} />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Runs</h2>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
          {tasks.map((task) => (
            <li key={task.id} className="flex flex-col gap-3 p-4">
              <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
                {task.title}
              </Link>
              <div className="grid gap-x-6 gap-y-4 lg:grid-cols-2">
                {NAMES.map((name, setup) => (
                  <RunsOn key={name} name={name} times={times} runs={runs.filter((run) => run.task === task.id && run.setup === setup)} />
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

function RunsOn({ name, times, runs }: { name: string; times: number; runs: ComparisonRun[] }) {
  const missing = times - runs.length
  return (
    <section aria-label={name} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs text-muted-foreground">{name}</h3>
      <ul className="flex flex-col gap-2">
        {runs.map((run) => {
          const { label, tone } = runLabel(run)
          const why = run.judgment?.state === 'done' || run.judgment?.state === 'failed' ? run.judgment.reason : run.state === 'failed' ? run.reason : undefined
          return (
            <li key={run.rerun} className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Link href={`/reruns/${run.rerun}`} className="underline underline-offset-4">
                  Run {run.time}
                </Link>
                <Badge variant={tone}>{label}</Badge>
                <span className="font-mono text-xs tabular-nums">{costLabel(run.usage)}</span>
                {run.totalMs !== undefined && <span className="font-mono text-xs tabular-nums">{waitLabel(run.totalMs)}</span>}
              </span>
              {why && <p className="line-clamp-3 text-xs wrap-anywhere text-muted-foreground">{why}</p>}
            </li>
          )
        })}
        {missing > 0 && <li className="text-xs text-muted-foreground">{missing === 1 ? '1 run is still to come' : `${missing} runs are still to come`}</li>}
      </ul>
    </section>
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
