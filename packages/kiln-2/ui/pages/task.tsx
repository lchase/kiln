import { useEffect, useRef, useState } from 'react'
import { isFinal, needsHelp, type HistoryEntry, type Task, type TaskDetails, type TaskSummary } from '../../src/task.js'
import { AnswerForm } from '@/components/answer-form'
import { CancelButton } from '@/components/cancel-button'
import { CheckList, ChecksForApproval, NewTestsResult } from '@/components/checks'
import { HelpForm } from '@/components/help-form'
import { Markdown } from '@/components/markdown'
import { PageHeader } from '@/components/page-header'
import { ReplyForm } from '@/components/reply-form'
import { StageFiles } from '@/components/stage-files'
import { StageOutput } from '@/components/stage-output'
import { TicketForm } from '@/components/ticket-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useNow, useTask } from '@/lib/api'
import { Link } from '@/lib/router'
import {
  costLabel, describeEntry, durationLabel, eventsOf, filesOf, openApproval, openQuestion, openTicket, outputsOf, pathOf, pullRequestLabel, ranWith, sourceLabel,
  stateLabel, stateTone, stepToShow, TABS, tabIn, tokensLabel, visitLabel, whenLabel, type PathStep, type Tab,
} from '@/lib/task-view'
import { cn } from '@/lib/utils'

export function TaskPage({ summary }: { summary: TaskSummary }) {
  const { data, error } = useTask(summary.id, summary.position)
  const now = useNow()
  const approval = data && openApproval(data)
  const asked = data && openQuestion(data)
  const unready = data && openTicket(data)
  const stage = summary.visit && !isFinal(summary.state) ? ` · ${visitLabel(summary.visit)}` : ''

  return (
    <>
      <PageHeader
        title={summary.title}
        above={
          <Link href="/" className="text-sm hover:underline">
            ← Tasks
          </Link>
        }
        actions={!isFinal(summary.state) && !data?.help && <CancelButton id={summary.id} />}
      >
        <Badge variant={stateTone(summary.state)}>
          {stateLabel(summary.state)}
          {stage}
        </Badge>
        {summary.url ? (
          <a href={summary.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            {sourceLabel(summary)}
          </a>
        ) : (
          <span>{sourceLabel(summary)}</span>
        )}
        <span>{summary.repo}</span>
        {summary.pullRequest && (
          <a href={summary.pullRequest} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            {pullRequestLabel(summary.pullRequest)}
          </a>
        )}
        <span>added {whenLabel(summary.createdAt, now)}</span>
      </PageHeader>
      <Outcome task={summary} />
      {approval && (
        <Card>
          <CardHeader>
            <CardTitle>{approval.question}</CardTitle>
            <CardDescription>Waiting for your answer. Nothing runs until you give it.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <ChecksForApproval history={data.history} />
            <AnswerForm key={approval.visit} taskId={summary.id} approval={approval.visit} />
          </CardContent>
        </Card>
      )}
      {asked && (
        <Card>
          <CardHeader>
            <CardTitle className="wrap-anywhere">{asked.question}</CardTitle>
            <CardDescription>{visitLabel(asked.visit)} asks you this. Nothing runs until you answer.</CardDescription>
          </CardHeader>
          <CardContent>
            <ReplyForm key={asked.visit} taskId={summary.id} asked={asked} />
          </CardContent>
        </Card>
      )}
      {unready && (
        <Card>
          <CardHeader>
            <CardTitle>This ticket isn't ready</CardTitle>
            <CardDescription>Nothing runs until it is changed, or you send it on.</CardDescription>
          </CardHeader>
          <CardContent>
            <TicketForm key={unready.visit} task={summary} unready={unready} />
          </CardContent>
        </Card>
      )}
      {data?.help && (
        <Card>
          <CardHeader>
            <CardTitle>How should it go on?</CardTitle>
            <CardDescription>Nothing runs until you decide.</CardDescription>
          </CardHeader>
          <CardContent>
            <HelpForm key={data.task.position} details={data} hideTries />
          </CardContent>
        </Card>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The task's details couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {data && <TaskTabs details={data} summary={summary} now={now} />}
    </>
  )
}

const TAB_NAMES: Record<Tab, string> = { stages: 'Stages', ticket: 'Ticket', history: 'History', details: 'Run details' }

function TaskTabs({ details, summary, now }: { details: TaskDetails; summary: TaskSummary; now: Date }) {
  const [tab, setTab] = useState(() => tabIn(location.search))
  // In the address, so that a reload or a shared link opens the same one.
  const show = (next: string) => {
    const search = next === 'stages' ? '' : `?tab=${next}`
    history.replaceState(null, '', `${location.pathname}${search}`)
    setTab(tabIn(search))
  }
  return (
    <Tabs value={tab} onValueChange={show}>
      <TabsList aria-label="About this task">
        {TABS.map((name) => (
          <TabsTrigger key={name} value={name}>
            {TAB_NAMES[name]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="stages">
        <Stages details={details} now={now} />
      </TabsContent>
      <TabsContent value="ticket">
        <Card>
          <CardContent>{details.task.text ? <Markdown text={details.task.text} /> : <p className="text-sm text-muted-foreground">No description.</p>}</CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="history">
        <History history={details.history} now={now} />
      </TabsContent>
      <TabsContent value="details" className="grid items-start gap-4 lg:grid-cols-2">
        <Facts details={details} summary={summary} now={now} />
        <RanWithCard history={details.history} />
      </TabsContent>
    </Tabs>
  )
}

function Outcome({ task: { state, reason } }: { task: Pick<Task, 'state' | 'reason'> }) {
  // An open question has its own form.
  if (!reason || state === 'waiting') return null
  const titles: Partial<Record<Task['state'], string>> = {
    failed: 'Why it failed',
    stuck: 'Why it is stuck',
    rejected: 'Why it was rejected',
  }
  return (
    <Alert variant={needsHelp(state) ? 'destructive' : 'default'}>
      <AlertTitle>{titles[state] ?? stateLabel(state)}</AlertTitle>
      <AlertDescription>{reason}</AlertDescription>
    </Alert>
  )
}

const DOTS: Record<PathStep['state'], string> = {
  done: 'bg-pass',
  now: 'bg-primary ring-4 ring-primary/30',
  failed: 'bg-destructive',
  later: 'border-2 border-input',
}
const STEP_NAMES: Record<PathStep['state'], string> = { done: 'done', now: 'now', failed: 'did not finish', later: 'not yet' }

/** The path of the task, and what one step of it did. */
function Stages({ details, now }: { details: TaskDetails; now: Date }) {
  // Until you pick a step, the page follows the work.
  const [picked, setPicked] = useState<string>()
  const steps = pathOf(details, now)
  const open = steps.find(({ key, state }) => key === picked && state !== 'later') ?? stepToShow(steps, details)
  if (!open) return <p className="text-sm text-muted-foreground">No stage has started yet.</p>
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <Path steps={steps} open={open.key} onOpen={setPicked} />
      <StepCard key={open.key} step={open} details={details} now={now} />
    </div>
  )
}

function Path({ steps, open, onOpen }: { steps: PathStep[]; open: string; onOpen: (key: string) => void }) {
  const list = useRef<HTMLOListElement>(null)
  // On a phone the path is one row, wider than the screen. `scrollIntoView` would move the whole page too.
  useEffect(() => {
    const current = list.current?.querySelector<HTMLElement>('[aria-current]')
    if (list.current && current) list.current.scrollLeft = current.offsetLeft - (list.current.clientWidth - current.offsetWidth) / 2
  }, [open])
  return (
    <ol ref={list} aria-label="Path" className="relative flex min-w-0 gap-1 overflow-x-auto p-1 lg:flex-col lg:overflow-visible">
      {steps.map((step) => (
        <li key={step.key} className="shrink-0">
          <button
            type="button"
            disabled={step.state === 'later'}
            aria-current={step.key === open ? 'step' : undefined}
            onClick={() => onOpen(step.key)}
            className={cn(
              'flex w-full cursor-pointer gap-3 rounded-md px-3 py-2 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 enabled:hover:bg-accent disabled:cursor-default',
              step.key === open && 'bg-accent',
            )}
          >
            <span className={cn('mt-1 size-3 shrink-0 rounded-full', DOTS[step.state])} />
            <span className="flex min-w-0 flex-col">
              <span className={cn('font-semibold wrap-anywhere', step.state === 'later' && 'text-muted-foreground')}>
                {step.name} <span className="sr-only">{STEP_NAMES[step.state]}</span>
              </span>
              <span className="text-xs text-muted-foreground">{step.detail}</span>
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}

function StepCard({ step, details: { task, history }, now }: { step: PathStep; details: TaskDetails; now: Date }) {
  const outputs = outputsOf(history, step.key)
  const events = eventsOf(history, step.key)
  const checked = history.findLast((entry) => entry.type === 'checks.finished' && entry.visit === step.key)
  const isEmpty = outputs.length === 0 && events.length === 0 && filesOf(history, step.key).length === 0
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <CardTitle className="wrap-anywhere">{step.name}</CardTitle>
        <CardDescription>{step.detail}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {isEmpty && <p className="text-sm text-muted-foreground">{step.state === 'now' ? 'What it produces shows up here once it is finished.' : 'It left nothing to show.'}</p>}
        {events.length > 0 && <Events entries={events} now={now} />}
        {outputs.map((output) => (
          <StageOutput key={output.name} {...output} isAlone />
        ))}
        <StageFiles taskId={task.id} history={history} visit={step.key} />
        {checked?.type === 'checks.finished' && (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold">Checks that Kiln ran</h3>
            <CheckList results={checked.results} />
            {checked.newTests && <NewTestsResult newTests={checked.newTests} />}
          </section>
        )}
      </CardContent>
    </Card>
  )
}

function History({ history, now }: { history: HistoryEntry[]; now: Date }) {
  return (
    <Card>
      <CardContent>
        <Events entries={history} now={now} />
      </CardContent>
    </Card>
  )
}

function Events({ entries, now }: { entries: HistoryEntry[]; now: Date }) {
  return (
    <ol className="flex flex-col gap-3">
      {entries.map((entry) => {
        const line = describeEntry(entry)
        return (
          line && (
            <li key={entry.position} className="flex gap-3 text-sm">
              <time dateTime={entry.at} title={new Date(entry.at).toLocaleString()} className="w-20 shrink-0 font-mono text-xs leading-5 text-muted-foreground">
                {whenLabel(entry.at, now)}
              </time>
              <div className="flex min-w-0 flex-col">
                <span className="text-xs font-semibold text-muted-foreground">{line.who}</span>
                <span className="wrap-anywhere whitespace-pre-line">{line.text}</span>
              </div>
            </li>
          )
        )
      })}
    </ol>
  )
}

function Facts({ details: { task }, summary, now }: { details: TaskDetails; summary: TaskSummary; now: Date }) {
  const end = isFinal(summary.state) ? Date.parse(summary.updatedAt) : now.getTime()
  const facts = [
    ['Time', durationLabel(end - Date.parse(task.createdAt))],
    ['Tokens', tokensLabel(summary.usage.tokens)],
    ['Cost', summary.usage.usd === undefined ? '–' : costLabel(summary.usage)],
    ['Workflow', task.workflow],
    ['Branch', task.branch ?? '–'],
    ['Factory version', task.factoryVersion?.slice(0, 7) ?? '–'],
  ]
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Run</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="text-right wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

function RanWithCard({ history }: { history: HistoryEntry[] }) {
  const groups = ranWith(history)
  if (groups.length === 0) return null
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Ran with</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {groups.map(({ tools, visits }) => (
          <div key={visits[0]?.visit} className="flex flex-col gap-2">
            <span className="text-xs text-muted-foreground">{tools}</span>
            {visits.map(({ visit, models }) => (
              <div key={visit} className="flex flex-col wrap-anywhere">
                <span>{visitLabel(visit)}</span>
                <span className="text-xs text-muted-foreground">{models}</span>
              </div>
            ))}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
