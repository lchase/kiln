import { useState, type ReactNode } from 'react'
import { ArrowLeftIcon } from 'lucide-react'
import type { TicketPlanSummary } from '../../src/plan.js'
import { allStages, sourcesFor } from '../../src/review.js'
import { isForYou, isReadyAsked, isRoundAsked, READY_QUESTION, ROUND_QUESTION, threadsOf, turnOf } from '../../src/open-pull-request.js'
import { needsHelp, pullRequestChecks, type TaskDetails, type TaskSummary } from '../../src/task.js'
import { AnswerForm } from '@/components/answer-form'
import { ChecksForApproval, FailedChecks } from '@/components/checks'
import { HelpForm } from '@/components/help-form'
import { Loading } from '@/components/loading'
import { asksToPost, PostReviewForm } from '@/components/post-review-form'
import { PlanToAnswer } from '@/components/plan-question'
import { PageHeader } from '@/components/page-header'
import { reviewFor, ReviewGlance } from '@/components/review'
import { Reason } from '@/components/reason'
import { ReadyForm } from '@/components/ready-form'
import { ReplyForm } from '@/components/reply-form'
import { RoundForm } from '@/components/round-form'
import { Said } from '@/components/said'
import { StageFiles } from '@/components/stage-files'
import { StageOutput } from '@/components/stage-output'
import { TicketForm } from '@/components/ticket-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Item } from '@/components/ui/item'
import { useChanges, useNow, useTask } from '@/lib/api'
import { Link } from '@/lib/router'
import { asksLabel, CAN_MERGE, openApproval, openQuestion, openTicket, outputsOf, sourceLabel, stateLabel, waitLabel, whyClosed } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** The page's answer: how much needs you. It is the size of a control, not of the metadata around it. */
export function WaitingLine({ count, plans = 0 }: { count: number; plans?: number }) {
  if (count + plans === 0) return 'Nothing needs you'
  const parts = [count > 0 && `${count} ${count === 1 ? 'task' : 'tasks'}`, plans > 0 && `${plans} ${plans === 1 ? 'plan' : 'plans'}`].filter((part) => part !== false)
  return <span className="text-sm font-medium text-human">{`${parts.join(' and ')} ${count + plans === 1 ? 'needs' : 'need'} you`}</span>
}

/** Everything that waits for you, the longest wait first, with one of them open. */
export function InboxPage({ tasks, plans = [] }: { tasks: TaskSummary[]; plans?: TicketPlanSummary[] }) {
  const now = useNow(10_000)
  // Where each task stood when it was answered here. Until Kiln reports it moved on, it would still look unanswered.
  const [answered, setAnswered] = useState<ReadonlyMap<number, number>>(new Map())
  const waiting = tasks.filter((task) => isForYou(task) && answered.get(task.id) !== task.position)

  const items = [
    ...waiting.map((task) => ({ key: `task ${task.id}`, since: task.updatedAt })),
    ...plans.filter(({ asks }) => asks).map((plan) => ({ key: `plan ${plan.id}`, since: plan.updatedAt })),
  ].sort((a, b) => a.since.localeCompare(b.since))

  // The open one stays open when someone else answers it, so it can say so instead of turning into another question.
  const [openKey, setOpenKey] = useState<string>()
  if (openKey === undefined && items[0]) setOpenKey(items[0].key)
  const open = tasks.find(({ id }) => `task ${id}` === openKey)
  const openPlan = plans.find(({ id }) => `plan ${id}` === openKey)
  // On a phone there is room for the list or for the open one, not for both.
  const [isReading, setReading] = useState(false)
  const show = (next: boolean) => {
    setReading(next)
    window.scrollTo(0, 0)
  }
  const pick = (key: string) => {
    setOpenKey(key)
    show(true)
  }

  const leave = (task: TaskSummary) => {
    setAnswered(new Map([...answered, [task.id, task.position]]))
    setOpenKey(items.find(({ key }) => key !== `task ${task.id}`)?.key)
    show(false)
  }

  return (
    <>
      <PageHeader title="Inbox">
        <WaitingLine count={waiting.length} plans={items.length - waiting.length} />
      </PageHeader>
      {!open && !openPlan && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>All answered</EmptyTitle>
            <EmptyDescription>A task shows up here as soon as it has a question for you, fails, gets stuck or can be merged. So does a plan that waits for your approval, or whose order isn't clear.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {(open || openPlan) && (
        <div className="grid items-start gap-5 lg:grid-cols-[20rem_1fr]">
          <ul aria-label="Waiting on you" className={cn('flex min-w-0 flex-col gap-2', isReading && 'max-lg:hidden')}>
            {items.map(({ key, since }) => {
              const task = tasks.find(({ id }) => `task ${id}` === key)
              const plan = plans.find(({ id }) => `plan ${id}` === key)
              const row = { isOpen: key === openKey, wait: waitLabel(now.getTime() - Date.parse(since)), onPick: () => pick(key) }
              if (plan) return <Row key={key} {...row} asks={plan.asks} title={plan.title} from={`${plan.repo} · Plan`} />
              return task && (
                <Row key={key} {...row} isTrouble={needsHelp(task.state)} asks={`${needsHelp(task.state) ? `${stateLabel(task.state)}: ` : ''}${asksLabel(task) ?? ''}`} title={task.title} from={`${task.repo} · ${sourceLabel(task)}`} />
              )
            })}
          </ul>
          <div className={cn('flex min-w-0 flex-col gap-3', !isReading && 'max-lg:hidden')}>
            <Button variant="ghost" size="sm" className="-ml-2.5 self-start lg:hidden" onClick={() => show(false)}>
              <ArrowLeftIcon aria-hidden /> All that needs you
            </Button>
            {open && <Question key={open.id} task={open} now={now} onAnswered={() => leave(open)} />}
            {openPlan && <PlanToAnswer key={openKey} summary={openPlan} />}
          </div>
        </div>
      )}
    </>
  )
}

interface RowProps {
  isOpen: boolean
  isTrouble?: boolean
  asks: ReactNode
  wait: string
  title: string
  from: string
  onPick: () => void
}

function Row({ isOpen, isTrouble = false, asks, wait, title, from, onPick }: RowProps) {
  return (
    <li>
      <Item asChild variant="outline" className={cn('w-full flex-col flex-nowrap items-stretch gap-1 bg-card text-left hover:bg-accent/50', isOpen && 'lg:border-primary lg:ring-1 lg:ring-primary')}>
        <button type="button" aria-pressed={isOpen} onClick={onPick}>
          <span className="flex justify-between gap-3 text-xs">
            <span className={cn('line-clamp-2 min-w-0 font-semibold wrap-anywhere', isTrouble ? 'text-destructive' : 'text-changes')}>{asks}</span>
            <span className="shrink-0 text-muted-foreground">{wait}</span>
          </span>
          <span className="font-semibold wrap-anywhere">{title}</span>
          <span className="text-xs text-muted-foreground">{from}</span>
        </button>
      </Item>
    </li>
  )
}

/** The threads in which a reviewer wrote again after Kiln's answer. */
function Returned({ details: { history } }: { details: TaskDetails }) {
  return (
    <>
      <p className="text-sm">Kiln doesn't argue with people, so this one is yours. Answer on GitHub, or push a change yourself. It leaves the Inbox once you have replied or the thread is resolved.</p>
      <ul className="flex flex-col gap-4">
        {threadsOf(history)
          .filter(({ hasReturned }) => hasReturned)
          .map(({ file, line, url, comments }) => (
            <li key={comments[0]?.id} className="flex min-w-0 flex-col gap-3 border-t pt-4 text-sm">
              <code className="font-mono text-xs wrap-anywhere">
                {file}
                {line !== undefined && `:${line}`}
              </code>
              <Said comments={comments} />
              <Button asChild variant="outline" className="self-start">
                <a href={url} target="_blank" rel="noreferrer">
                  Answer on GitHub
                </a>
              </Button>
            </li>
          ))}
      </ul>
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
const waitedFor = (task: TaskSummary, now: Date) => waitLabel(now.getTime() - Date.parse(task.updatedAt))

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
  if (!data) return <Loading />

  const approval = openApproval(data)
  const asked = openQuestion(data)
  const unready = openTicket(data)
  const isReady = isReadyAsked(data.task, data.history)
  const isRound = isRoundAsked(data.task, data.history)
  const { canMerge, hasReturned, why } = turnOf(data.task, data.history) ?? {}
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-base leading-snug wrap-anywhere">{(approval ?? asked)?.question ?? (isReady ? READY_QUESTION : isRound ? ROUND_QUESTION : hasReturned ? why : canMerge ? CAN_MERGE : unready ? UNREADY_TITLE : data.help ? HELP_TITLES[data.task.state] : 'This no longer needs you')}</CardTitle>
        <CardDescription>
          <Link href={`/tasks/${task.id}`} className="underline underline-offset-4">
            {task.title}
          </Link>
          {(approval || asked || unready || isReady || isRound || hasReturned || canMerge || data.help) && ` · waiting for ${waitedFor(task, now)}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {approval ? (
          <>
            {!asksToPost(data, approval.visit) && outputsOf(data.history, approval.about).map((output) => <StageOutput key={output.name} {...output} />)}
            <StageFiles taskId={task.id} history={data.history} visit={approval.about} />
            {asksToPost(data, approval.visit) ? (
              <PostReviewForm key={approval.visit} details={data} approval={approval} onAnswered={onAnswered} />
            ) : sourcesFor(allStages(data), approval.visit) ? (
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
        ) : isReady ? (
          <ReadyForm key={data.task.position} details={data} canEnd onAnswered={onAnswered} />
        ) : isRound ? (
          <>
            <p className="text-sm">Kiln worked on what people said about the pull request. Nothing is on GitHub until you agree.</p>
            <RoundForm key={data.task.position} details={data} onAnswered={onAnswered} />
          </>
        ) : hasReturned ? (
          <Returned details={data} />
        ) : canMerge ? (
          <>
            <p className="text-sm">It is approved, GitHub's checks have passed, and no thread waits for an answer. Merge it on GitHub, and Kiln finishes the task.</p>
            <Button asChild className="self-end">
              <a href={data.task.pullRequest} target="_blank" rel="noreferrer">
                Open it on GitHub
              </a>
            </Button>
          </>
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
            {data.help.startsRound && <FailedChecks checks={pullRequestChecks(data.history)} />}
            <HelpForm key={data.task.position} details={data} onHelped={onAnswered} />
          </>
        ) : (
          <p className="text-sm">{whyClosed(data)}</p>
        )}
      </CardContent>
    </Card>
  )
}
