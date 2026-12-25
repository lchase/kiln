import { isFinal, needsHelp, type HistoryEntry, type Task, type TaskDetails, type TaskSummary } from '../../src/task.js'
import { AnswerForm } from '@/components/answer-form'
import { CancelButton } from '@/components/cancel-button'
import { HelpForm } from '@/components/help-form'
import { PageHeader } from '@/components/page-header'
import { ReplyForm } from '@/components/reply-form'
import { StageFiles } from '@/components/stage-files'
import { StageOutput } from '@/components/stage-output'
import { TicketForm } from '@/components/ticket-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useNow, useTask } from '@/lib/api'
import { Link } from '@/lib/router'
import {
  costLabel, describeEntry, durationLabel, openApproval, openQuestion, openTicket, outputsOf, pathOf, pullRequestLabel, ranWith, sourceLabel, stateLabel, stateTone,
  tokensLabel, visitLabel, whenLabel, type PathStep,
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
          <CardContent>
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
            <HelpForm key={data.task.position} details={data} />
          </CardContent>
        </Card>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The task's details couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {data && (
        <div className="grid items-start gap-5 lg:grid-cols-[15rem_1fr] xl:grid-cols-[15rem_1fr_16rem]">
          <Path steps={pathOf(data, now)} />
          <div className="flex min-w-0 flex-col gap-5">
            <Outputs taskId={summary.id} history={data.history} />
            <History history={data.history} now={now} />
            <Card>
              <CardHeader>
                <CardTitle>The task</CardTitle>
              </CardHeader>
              <CardContent className="text-sm wrap-anywhere whitespace-pre-wrap">{data.task.text || 'No description.'}</CardContent>
            </Card>
          </div>
          <div className="flex min-w-0 flex-col gap-5">
            <Facts details={data} summary={summary} now={now} />
            <RanWithCard history={data.history} />
          </div>
        </div>
      )}
    </>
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

function Path({ steps }: { steps: PathStep[] }) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Path</CardTitle>
      </CardHeader>
      <CardContent>
        {steps.length === 0 && <p className="text-sm text-muted-foreground">No stage has started yet.</p>}
        <ol>
          {steps.map((step) => (
            <li key={step.key} className="group flex gap-3">
              <div className="flex flex-col items-center">
                <span className={cn('mt-1 size-3.5 shrink-0 rounded-full', DOTS[step.state])} />
                <span className="w-0.5 flex-1 bg-border group-last:hidden" />
              </div>
              <div className="flex min-w-0 flex-col pb-4 text-sm group-last:pb-0">
                <span className={cn('font-semibold wrap-anywhere', step.state === 'later' && 'text-muted-foreground')}>
                  {step.name} <span className="sr-only">{STEP_NAMES[step.state]}</span>
                </span>
                <span className="text-xs text-muted-foreground">{step.detail}</span>
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}

function Outputs({ taskId, history }: { taskId: number; history: HistoryEntry[] }) {
  const outputs = outputsOf(history)
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>What each stage produced</CardTitle>
        <CardDescription>Checked by Kiln before work moves on, where the stage defines its output</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {outputs.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
        {outputs.map((output) => (
          <StageOutput key={`${output.visit}/${output.name}`} {...output} />
        ))}
        <StageFiles taskId={taskId} history={history} />
      </CardContent>
    </Card>
  )
}

function History({ history, now }: { history: HistoryEntry[]; now: Date }) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>History</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col gap-3">
          {history.map((entry) => {
            const line = describeEntry(entry)
            return (
              line && (
                <li key={entry.position} className="flex gap-3 text-sm">
                  <time
                    dateTime={entry.at}
                    title={new Date(entry.at).toLocaleString()}
                    className="w-20 shrink-0 font-mono text-xs leading-5 text-muted-foreground"
                  >
                    {whenLabel(entry.at, now)}
                  </time>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-xs font-semibold text-muted-foreground">{line.who}</span>
                    <span className="wrap-anywhere">{line.text}</span>
                  </div>
                </li>
              )
            )
          })}
        </ol>
      </CardContent>
    </Card>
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
