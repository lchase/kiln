import { useState } from 'react'
import { sourcesFor } from '../../src/review.js'
import { needsHelp, needsYou, type TaskDetails, type TaskSummary } from '../../src/task.js'
import { AnswerForm } from '@/components/answer-form'
import { ChecksForApproval } from '@/components/checks'
import { HelpForm } from '@/components/help-form'
import { PageHeader } from '@/components/page-header'
import { reviewFor, ReviewGlance } from '@/components/review'
import { Reason } from '@/components/reason'
import { ReplyForm } from '@/components/reply-form'
import { StageFiles } from '@/components/stage-files'
import { StageOutput } from '@/components/stage-output'
import { TicketForm } from '@/components/ticket-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { useChanges, useNow, useTask } from '@/lib/api'
import { Link } from '@/lib/router'
import { durationLabel, openApproval, openQuestion, openTicket, outputsOf, reasonParts, sourceLabel, stateLabel, whyClosed } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** Everything that waits for you, the longest wait first, with one of them open. */
export function InboxPage({ tasks }: { tasks: TaskSummary[] }) {
  const now = useNow()
  // Where each task stood when it was answered here. Until Kiln reports it moved on, it would still look unanswered.
  const [answered, setAnswered] = useState<ReadonlyMap<number, number>>(new Map())
  const waiting = tasks
    .filter((task) => needsYou(task.state) && answered.get(task.id) !== task.position)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))

  // The open one stays open when someone else answers it, so it can say so instead of turning into another question.
  const [openId, setOpenId] = useState<number>()
  if (openId === undefined && waiting[0]) setOpenId(waiting[0].id)
  const open = tasks.find(({ id }) => id === openId)

  const leave = (task: TaskSummary) => {
    setAnswered(new Map([...answered, [task.id, task.position]]))
    setOpenId(waiting.find(({ id }) => id !== task.id)?.id)
  }

  return (
    <>
      <PageHeader title="Inbox">
        {waiting.length === 0 ? 'Nothing needs you' : `${waiting.length} ${waiting.length === 1 ? 'task needs' : 'tasks need'} you`}
      </PageHeader>
      {!open && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>All answered</EmptyTitle>
            <EmptyDescription>A task shows up here as soon as it has a question for you, fails or gets stuck.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {open && (
        <div className="grid items-start gap-5 lg:grid-cols-[20rem_1fr]">
          <ul aria-label="Waiting on you" className="flex min-w-0 flex-col gap-2">
            {waiting.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  aria-pressed={task.id === openId}
                  onClick={() => setOpenId(task.id)}
                  className={cn(
                    'flex w-full cursor-pointer flex-col gap-1 rounded-lg border bg-card p-4 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    task.id === openId && 'border-primary ring-1 ring-primary',
                  )}
                >
                  <span className="flex justify-between gap-3 text-xs">
                    <span className={cn('line-clamp-2 min-w-0 font-semibold wrap-anywhere', needsHelp(task.state) ? 'text-destructive' : 'text-changes')}>
                      {needsHelp(task.state) && `${stateLabel(task.state)}: `}
                      {task.reason && reasonParts(task.reason).words}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{waitedFor(task, now)}</span>
                  </span>
                  <span className="font-semibold wrap-anywhere">{task.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {task.repo} · {sourceLabel(task)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Question key={open.id} task={open} now={now} onAnswered={() => leave(open)} />
        </div>
      )}
    </>
  )
}

/** Finished work in short. The task's page has all of it. */
function ReviewToAnswer({ details, approval, onAnswered }: { details: TaskDetails; approval: string; onAnswered: () => void }) {
  const { task, history } = details
  const review = reviewFor(details, approval)
  const changes = useChanges(task.id, task.position)
  return (
    <>
      <ReviewGlance review={review} history={history} changes={changes} />
      <Button asChild variant="outline" className="self-start">
        <Link href={`/tasks/${task.id}`}>See the proof, findings and changes</Link>
      </Button>
      <AnswerForm key={approval} taskId={task.id} approval={approval} unproven={review.unproven} onAnswered={onAnswered} />
    </>
  )
}

const HELP_TITLES: Partial<Record<TaskSummary['state'], string>> = { stuck: 'This task is stuck', failed: 'This task failed' }

const UNREADY_TITLE = "This ticket isn't ready"

/** Nothing changes on a task while it waits, so its last change is when it asked. */
const waitedFor = (task: TaskSummary, now: Date) => durationLabel(now.getTime() - Date.parse(task.updatedAt))

function Question({ task, now, onAnswered }: { task: TaskSummary; now: Date; onAnswered: () => void }) {
  const { data, error } = useTask(task.id, task.position)
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>The question couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }
  if (!data) return null

  const approval = openApproval(data)
  const asked = openQuestion(data)
  const unready = openTicket(data)
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-lg leading-snug wrap-anywhere">{(approval ?? asked)?.question ?? (unready ? UNREADY_TITLE : data.help ? HELP_TITLES[data.task.state] : 'This no longer needs you')}</CardTitle>
        <CardDescription>
          <Link href={`/tasks/${task.id}`} className="underline underline-offset-4">
            {task.title}
          </Link>
          {(approval || asked || unready || data.help) && ` · waiting for ${waitedFor(task, now)}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {approval ? (
          <>
            {outputsOf(data.history, approval.about).map((output) => (
              <StageOutput key={output.name} {...output} />
            ))}
            <StageFiles taskId={task.id} history={data.history} visit={approval.about} />
            {sourcesFor(data.stages, approval.visit) ? (
              <ReviewToAnswer details={data} approval={approval.visit} onAnswered={onAnswered} />
            ) : (
              <>
                <ChecksForApproval history={data.history} />
                <AnswerForm key={approval.visit} taskId={task.id} approval={approval.visit} onAnswered={onAnswered} />
              </>
            )}
          </>
        ) : asked ? (
          <ReplyForm key={asked.visit} taskId={task.id} asked={asked} canEnd onAnswered={onAnswered} />
        ) : unready ? (
          <TicketForm key={unready.visit} task={task} unready={unready} canEnd onAnswered={onAnswered} />
        ) : data.help ? (
          <>
            <Alert variant="destructive">
              <AlertTitle>What happened</AlertTitle>
              <AlertDescription>
                <Reason text={data.task.reason ?? ''} />
              </AlertDescription>
            </Alert>
            <HelpForm key={data.task.position} details={data} onHelped={onAnswered} />
          </>
        ) : (
          <p className="text-sm">{whyClosed(data)}</p>
        )}
      </CardContent>
    </Card>
  )
}
