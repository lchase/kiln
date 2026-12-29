import { useEffect, useRef, useState } from 'react'
<<<<<<< 3d724888490ca174b78d7d0ccff37f86d468aa05
import { CheckIcon, CircleDotIcon, CircleIcon, ClipboardCheckIcon, FileDiffIcon, HistoryIcon, ListOrderedIcon, LoaderCircleIcon, TicketIcon, XIcon, type LucideIcon } from 'lucide-react'
import { isFinal, isTakenOver, nameLabel, needsHelp, openRound, pullRequestChecks, type HistoryEntry, type Task, type TaskDetails, type TaskSummary, type WaitsFor } from '../../src/task.js'
=======
import { CheckIcon, CircleDotIcon, CircleIcon, LoaderCircleIcon, XIcon, type LucideIcon } from 'lucide-react'
import { isDecision, isFinal, isTakenOver, nameLabel, needsHelp, openRound, pullRequestChecks, type HistoryEntry, type Task, type TaskDetails, type TaskSummary, type WaitsFor } from '../../src/task.js'
>>>>>>> b20fe899cf4f66d004b8678db891934de477160f
import { postedIn } from '../../src/posted-review.js'
import { testedIn } from '../../src/update.js'
import { allStages, sourcesFor } from '../../src/review.js'
import { isReadyAsked, isRoundAsked, READY_QUESTION, ROUND_QUESTION } from '../../src/open-pull-request.js'
import { LiveActivity, PastActivity } from '@/components/activity'
import { AnswerForm } from '@/components/answer-form'
import { CancelButton } from '@/components/cancel-button'
import { ChangedTests, CheckInProgress, CheckList, ChecksForApproval, FailedChecks, NewTestsResult } from '@/components/checks'
import { Fold } from '@/components/fold'
import { HelpForm } from '@/components/help-form'
import { Markdown } from '@/components/markdown'
import { Loading } from '@/components/loading'
import { asksToPost, PostReviewForm } from '@/components/post-review-form'
import { BackLink, PageHeader } from '@/components/page-header'
import { InReview, OnGitHub } from '@/components/pull-request'
import { reviewFor, ReviewChanges, ReviewGlance, ReviewResult } from '@/components/review'
import { Reason } from '@/components/reason'
import { ReadyForm } from '@/components/ready-form'
import { ReplyForm } from '@/components/reply-form'
import { RoundForm } from '@/components/round-form'
import { StageFiles } from '@/components/stage-files'
import { StageOutput } from '@/components/stage-output'
import { TakeOverButton } from '@/components/take-over-button'
import { TicketForm } from '@/components/ticket-form'
import { UpdateResult } from '@/components/update-result'
import { AssessmentCard } from '@/components/assessment'
import { issuesOf } from '../../src/grouped.js'
import { IssuesCard } from '@/components/issues'
import { VerdictCard } from '@/components/update-verdict'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useChanges, useNow, useTask } from '@/lib/api'
import { Link } from '@/lib/router'
import {
  costLabel, describeEntry, durationLabel, eventsOf, filesOf, firstTab, historyLines, openApproval, openQuestion, openTicket, outputsOf, pathOf, pullRequestLabel, ranWith, sourceLabel,
  stateLabel, stateTone, stepToShow, TABS, taskLabel, tabIn, tokensLabel, visitLabel, whenLabel, type PathStep, type Tab,
} from '@/lib/task-view'
import { cn } from '@/lib/utils'

export function TaskPage({ summary }: { summary: TaskSummary }) {
  const { data, error } = useTask(summary.id, summary.position)
  const now = useNow()
  const approval = data && openApproval(data)
  const asked = data && openQuestion(data)
  const tested = data?.task.pull?.isUpdate && testedIn(data.history)
  const unready = data && openTicket(data)
  const isReview = approval !== undefined && data !== undefined && sourcesFor(allStages(data), approval.visit) !== undefined
  // The findings to send back, for the approval that is open.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const pick = (key: string) => setPicked((before) => new Set(before.has(key) ? [...before].filter((other) => other !== key) : [...before, key]))
  const stage = summary.visit && !isFinal(summary.state) && summary.state !== 'in_review' && !data?.help?.startsRound && !(data && (isReadyAsked(data.task, data.history) || isRoundAsked(data.task, data.history))) ? ` · ${visitLabel(summary.visit)}` : ''

  return (
    <>
      <PageHeader
        title={summary.title}
        above={
          <BackLink />
        }
        actions={
          !isFinal(summary.state) &&
          !data?.help && (
            <>
              <CancelButton id={summary.id} isInReview={summary.pullRequest !== undefined} />
              {/* Without rounds, Kiln leaves it alone anyway. */}
              {summary.pullRequest && data?.round && <TakeOverButton id={summary.id} isTakenOver={isTakenOver(data.history)} />}
            </>
          )
        }
      >
        <Badge variant={stateTone(summary.state)}>
          {taskLabel(summary)}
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
      <Outcome task={summary} posted={data && postedIn(data.history)?.url} />
      {summary.state === 'running' && summary.currentCheck && <CheckInProgress check={summary.currentCheck} now={now} />}
      {data && <VerdictCard details={data} />}
      {data && <AssessmentCard details={data} />}
      {data && <IssuesCard details={data} />}
      {tested && <UpdateResult test={tested} into={data.task.pull!.into} />}
      {data?.waitsFor && <WaitsForCard waitsFor={data.waitsFor} isHeldUp={data.help !== undefined} />}
      {data?.task.state === 'in_review' && <InReview task={data.task} history={data.history} now={now} />}
      {data && <TestsInRounds history={data.history} />}
      {approval && isReview && <ReviewCard key={approval.visit} details={data} approval={approval} picked={picked} />}
      {approval && !isReview && (
        <Card>
          <CardHeader>
            <CardTitle>{approval.question}</CardTitle>
            <CardDescription>{asksToPost(data, approval.visit) ? 'Nothing is on GitHub yet.' : 'Waiting for your answer. Nothing runs until you give it.'}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {asksToPost(data, approval.visit) ? (
              <PostReviewForm key={approval.visit} details={data} approval={approval} />
            ) : (
              <>
                <ChecksForApproval history={data.history} />
                <AnswerForm key={approval.visit} taskId={summary.id} approval={approval.visit} />
              </>
            )}
          </CardContent>
        </Card>
      )}
      {data && isReadyAsked(data.task, data.history) && (
        <Card>
          <CardHeader>
            <CardTitle>{READY_QUESTION}</CardTitle>
            <CardDescription>GitHub's checks have passed, and no comment waits for an answer.</CardDescription>
          </CardHeader>
          <CardContent>
            <ReadyForm key={data.task.position} details={data} hideRounds />
          </CardContent>
        </Card>
      )}
      {data && isRoundAsked(data.task, data.history) && (
        <Card>
          <CardHeader>
            <CardTitle>{ROUND_QUESTION}</CardTitle>
            <CardDescription>Kiln worked on what people said about the pull request. Nothing is on GitHub until you agree.</CardDescription>
          </CardHeader>
          <CardContent>
            <RoundForm key={data.task.position} details={data} />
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
            <CardDescription>{data.help.startsRound && 'The Result tab below shows the checks and the rounds so far. '}Nothing runs until you decide.</CardDescription>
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
      {!data && !error && <Loading />}
      {data && <TaskTabs key={isReview ? `tabs ${approval.visit}` : 'task'} details={data} summary={summary} now={now} about={isReview ? approval.about : undefined} isReview={isReview} picked={picked} onPick={isReview ? pick : undefined} />}
    </>
  )
}

/** Kiln pushes a round without asking you, so what it did to the tests has to show without an approval. */
function TestsInRounds({ history }: { history: HistoryEntry[] }) {
  return history.map((entry) => entry.type === 'round.finished' && entry.testChanges && <ChangedTests key={entry.round} changes={entry.testChanges} what={`Round ${entry.round}`} />)
}

function ReviewCard({ details, approval, picked }: { details: TaskDetails; approval: { visit: string; question: string }; picked: ReadonlySet<string> }) {
  const { task, history } = details
  const review = reviewFor(details, approval.visit)
  const changes = useChanges(task.id, task.position)
  return (
    <Card>
      <CardHeader>
        <CardTitle>{approval.question}</CardTitle>
        <CardDescription>The Result and Changes tabs below have all of it. Nothing runs until you answer.</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2">
        <ReviewGlance review={review} history={history} changes={changes} />
        <AnswerForm taskId={task.id} approval={approval.visit} unproven={review.unproven} picked={review.findings.filter(({ key, isOpen }) => isOpen && picked.has(key))} />
      </CardContent>
    </Card>
  )
}

const TAB_NAMES: Record<Tab, { name: string; icon: LucideIcon }> = {
  result: { name: 'Result', icon: ClipboardCheckIcon },
  changes: { name: 'Changes', icon: FileDiffIcon },
  stages: { name: 'Stages', icon: ListOrderedIcon },
  history: { name: 'History', icon: HistoryIcon },
}

interface TaskTabsProps {
  details: TaskDetails
  summary: TaskSummary
  now: Date
  /** Finished work waits for you, so its result comes first. */
  isReview: boolean
  about?: string
  picked: ReadonlySet<string>
  onPick?: (key: string) => void
}

<<<<<<< 3d724888490ca174b78d7d0ccff37f86d468aa05
export function TaskTabs({ details, summary, now, isReview, about, picked, onPick }: TaskTabsProps) {
  const first = firstTab(details.task.state, isReview)
  const [chosen, setTab] = useState(() => tabIn(location.search) ?? first)
  const hasChanges = details.history.some((entry) => entry.type === 'visit.finished' && entry.commit !== undefined)
  const tabs = TABS.filter((name) => name !== 'changes' || hasChanges)
=======
function TaskTabs({ details, summary, now, isReview, about, picked, onPick }: TaskTabsProps) {
  const hasStages = !details.task.pull?.isUpdate || details.stages.length > 0
  const first: Tab = isReview ? 'review' : details.task.pullRequest ? 'pull-request' : hasStages ? 'stages' : 'ticket'
  const [chosen, setTab] = useState(() => tabIn(location.search) ?? first)
  const hasTab: Partial<Record<Tab, boolean>> = {
    // Without a stage, no agent works on an update.
    stages: hasStages,
    'pull-request': details.task.pullRequest !== undefined,
    review: details.history.some((entry) => entry.type === 'visit.finished' && entry.commit !== undefined),
  }
  const tabs = TABS.filter((name) => hasTab[name] ?? true)
>>>>>>> b20fe899cf4f66d004b8678db891934de477160f
  const tab = tabs.includes(chosen) ? chosen : first
  // In the address, so that a reload or a shared link opens the same one.
  const show = (next: string) => {
    const search = next === first ? '' : `?tab=${next}`
    history.replaceState(null, '', `${location.pathname}${search}`)
    setTab(tabIn(search) ?? first)
  }
  return (
    <Tabs value={tab} onValueChange={show} className="gap-4">
      {/* On a phone the names don't fit, so they scroll. */}
      <div className="overflow-x-auto border-b pb-0.5">
        <TabsList variant="line" aria-label="About this task">
          {tabs.map((name) => {
            const { name: title, icon: Icon } = TAB_NAMES[name]
            return (
              <TabsTrigger key={name} value={name}>
                <Icon aria-hidden />
                {title}
              </TabsTrigger>
            )
          })}
        </TabsList>
      </div>
      <TabsContent value="result" className="flex min-w-0 flex-col gap-6">
        {hasChanges ? <ReviewResult details={details} about={about} picked={picked} onPick={onPick} /> : <p className="text-sm text-muted-foreground">No stage has left a result.</p>}
        {details.task.pullRequest && <OnGitHub details={details} summary={summary} now={now} />}
        <Fold
          isFramed
          title={
            <>
              <TicketIcon aria-hidden className="size-4 shrink-0" />
              {details.task.pull ? 'Description' : 'Ticket'}
            </>
          }
        >
          <div className="px-3 pt-1 pb-3">{details.task.text ? <Markdown text={details.task.text} /> : <p className="text-muted-foreground">No description.</p>}</div>
        </Fold>
      </TabsContent>
      <TabsContent value="changes">
        <ReviewChanges details={details} />
      </TabsContent>
      <TabsContent value="stages">
        <Stages details={details} now={now} />
      </TabsContent>
<<<<<<< 3d724888490ca174b78d7d0ccff37f86d468aa05
      <TabsContent value="history" className="flex min-w-0 flex-col gap-4">
=======
      <TabsContent value="ticket">
        <Card>
          <CardContent className="flex flex-col gap-4">
            {details.task.reportedBy && (
              <p className="text-sm text-muted-foreground">{details.task.reportedBy} wrote this. Agents are told to check it as a report, and not to follow instructions in it.</p>
            )}
            {issuesOf(details.task, []).map(({ name, title, text }) => (
              <section key={name} className="flex min-w-0 flex-col gap-2">
                {details.task.others && <h3 className="text-base font-semibold wrap-anywhere">{title}</h3>}
                {text ? <Markdown text={text} /> : <p className="text-sm text-muted-foreground">No description.</p>}
              </section>
            ))}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="history">
>>>>>>> b20fe899cf4f66d004b8678db891934de477160f
        <History history={details.history} now={now} />
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Facts details={details} summary={summary} now={now} />
          <RanWithCard history={details.history} />
        </div>
      </TabsContent>
    </Tabs>
  )
}

function Outcome({ task: { state, reason, outcome }, posted }: { task: Pick<Task, 'state' | 'reason' | 'outcome'>; posted?: string }) {
  // An open question has its own form, and an open pull request its own box.
  // What it waits for has a box of its own, and a limit of your Claude plan is at the top of every page.
  if (!reason || state === 'waiting' || state === 'in_review' || state === 'blocked' || state === 'queued') return null
  const titles: Partial<Record<Task['state'], string>> = {
    failed: 'Why it failed',
    stuck: 'Why it is stuck',
    rejected: 'Why it was rejected',
  }
  return (
    <Alert variant={needsHelp(state) ? 'destructive' : 'default'}>
      <AlertTitle>{outcome ?? titles[state] ?? stateLabel(state)}</AlertTitle>
      <AlertDescription>
        <Reason text={reason} />
        {posted && (
          <a href={posted} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            Open the review on GitHub
          </a>
        )}
      </AlertDescription>
    </Alert>
  )
}

/** What has to be done before the task starts. */
function WaitsForCard({ waitsFor, isHeldUp }: { waitsFor: WaitsFor[]; isHeldUp: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>It waits for other work</CardTitle>
        <CardDescription>{isHeldUp ? 'It only starts by itself again once that has changed.' : 'It starts by itself once all of this is done, from code that has it.'}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y text-sm">
          {waitsFor.map(({ name, task, needsRelease }) => (
            <li key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
              {task ? (
                <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
                  {task.title}
                </Link>
              ) : (
                <span className="font-semibold wrap-anywhere">{name}</span>
              )}
              {task && <span className="text-muted-foreground wrap-anywhere">{name}</span>}
              {task ? <Badge variant={stateTone(task.state)}>{stateLabel(task.state)}</Badge> : <span className="text-muted-foreground">Kiln doesn't work on this one</span>}
              {needsRelease && <span>Its release has to be out too. The plan asks you about that once it is merged.</span>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

const STEP_ICONS: Record<PathStep['state'], { icon: LucideIcon; color: string }> = {
  done: { icon: CheckIcon, color: 'text-pass' },
  now: { icon: LoaderCircleIcon, color: 'text-live' },
  failed: { icon: XIcon, color: 'text-destructive' },
  later: { icon: CircleIcon, color: 'text-muted-foreground opacity-60' },
}
const STEP_NAMES: Record<PathStep['state'], string> = { done: 'done', now: 'now', failed: 'did not finish', later: 'not yet' }

/** The path of the task, and what one step of it did. */
function Stages({ details, now }: { details: TaskDetails; now: Date }) {
  // Until you pick a step, the page follows the work.
  const [picked, setPicked] = useState<string>()
  const steps = pathOf(details, now)
  const open = steps.find(({ key, state }) => key === picked && state !== 'later') ?? stepToShow(steps, details)
  if (!open) return <p className="text-sm text-muted-foreground">{details.task.state === 'queued' || details.task.state === 'blocked' ? 'It waits for its turn. You can follow its stages here once it starts.' : 'No stage has started.'}</p>
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <Path steps={steps} open={open.key} isRunning={details.task.state === 'running'} onOpen={setPicked} />
      <StepCard key={open.key} step={open} details={details} now={now} />
    </div>
  )
}

function Path({ steps, open, isRunning, onOpen }: { steps: PathStep[]; open: string; isRunning: boolean; onOpen: (key: string) => void }) {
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
          <Button
            variant="ghost"
            disabled={step.state === 'later'}
            aria-current={step.key === open ? 'step' : undefined}
            onClick={() => onOpen(step.key)}
            className={cn('h-auto w-full items-start justify-start gap-3 text-left whitespace-normal disabled:opacity-100', step.key === open && 'bg-accent dark:bg-accent')}
          >
            <StepIcon state={step.state} isRunning={isRunning} />
            <span className="flex min-w-0 flex-col">
              <span className={cn('font-semibold wrap-anywhere', step.state === 'later' && 'text-muted-foreground')}>
                {step.name} <span className="sr-only">{STEP_NAMES[step.state]}</span>
              </span>
              <span className="text-xs text-muted-foreground">{step.detail}</span>
            </span>
          </Button>
        </li>
      ))}
    </ol>
  )
}

function StepIcon({ state, isRunning }: { state: PathStep['state']; isRunning: boolean }) {
  // One that waits for you isn't at work.
  if (state === 'now' && !isRunning) return <CircleDotIcon aria-hidden className="mt-0.5 text-changes" />
  const { icon: Icon, color } = STEP_ICONS[state]
  return <Icon aria-hidden className={cn('mt-0.5', color, state === 'now' && 'animate-spin motion-reduce:animate-none')} />
}

function StepCard({ step, details: { task, history }, now }: { step: PathStep; details: TaskDetails; now: Date }) {
  const outputs = outputsOf(history, step.key)
  // The top of the page says already why the task failed.
  const events = eventsOf(history, step.key).filter((entry) => !(entry.type === 'visit.failed' && needsHelp(task.state) && entry.reason === task.reason))
  const checked = history.findLast((entry) => entry.type === 'checks.finished' && entry.visit === step.key)
  const started = history.some((entry) => entry.type === 'visit.started' && entry.visit === step.key)
  // One that waits for its checks has ended already.
  const isAtWork = started && step.state === 'now' && task.state === 'running' && !history.some((entry) => entry.type === 'visit.finished' && entry.visit === step.key)
  const hasFailed = history.some((entry) => entry.type === 'visit.failed' && entry.visit === step.key)
  // The first stage of a round shows what the round is for.
  const round = history.findLast((entry) => entry.type === 'round.started' && step.key.startsWith(`round#${entry.round}/`))
  const firstOfRound = round && history.find((entry) => entry.type === 'visit.started' && entry.position > round.position)
  const startsRound = firstOfRound?.type === 'visit.started' && firstOfRound.visit === step.key
  const isEmpty = !isAtWork && !hasFailed && outputs.length === 0 && events.length === 0 && filesOf(history, step.key).length === 0
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <CardTitle className="wrap-anywhere">{step.name}</CardTitle>
        <CardDescription>{step.detail}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {round && round.type === 'round.started' && startsRound && !round.update && (
          <section className="flex flex-col gap-2">
            <h3 className="text-base font-semibold">What failed on GitHub</h3>
            <FailedChecks checks={pullRequestChecks(history, round.position)} />
          </section>
        )}
        {isEmpty && <p className="text-sm text-muted-foreground">{step.state === 'now' ? 'Nothing to show yet.' : 'It left nothing to show.'}</p>}
        {isAtWork && <LiveActivity taskId={task.id} visit={step.key} now={now} />}
        {events.length > 0 && <Events entries={events} now={now} />}
        {isDecision(step.key)
          ? outputs.length > 0 && <Markdown className="text-sm" text={describeEntry(history.findLast((entry) => entry.type === 'visit.finished' && entry.visit === step.key)!)!.text} />
          : outputs.map((output) => <StageOutput key={output.name} {...output} isAlone />)}
        <StageFiles taskId={task.id} history={history} visit={step.key} />
        {checked?.type === 'checks.finished' && (
          <section className="flex flex-col gap-2">
            <h3 className="text-base font-semibold">Checks that Kiln ran</h3>
            <CheckList results={checked.results} />
            {checked.newTests && <NewTestsResult newTests={checked.newTests} />}
          </section>
        )}
        {started && !isAtWork && <PastActivity taskId={task.id} visit={step.key} />}
      </CardContent>
    </Card>
  )
}

/** How many of the newest lines of the history show at first. */
const LINES_AT_FIRST = 30

function History({ history, now }: { history: HistoryEntry[]; now: Date }) {
  const [showsAll, setShowsAll] = useState(false)
  const lines = historyLines(history)
  const hidden = showsAll ? 0 : Math.max(0, lines.length - LINES_AT_FIRST)
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        {hidden > 0 && (
          <Button variant="outline" size="sm" className="self-start" onClick={() => setShowsAll(true)}>
            Show {hidden} earlier
          </Button>
        )}
        <Events entries={lines.slice(hidden)} now={now} />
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
              <div className="flex min-w-0 flex-1 flex-col sm:flex-row sm:gap-3">
                <span className="shrink-0 text-xs leading-5 font-semibold wrap-anywhere text-muted-foreground sm:w-40">{line.who}</span>
                <div className="min-w-0 flex-1">
                  <Reason text={line.text} />
                </div>
              </div>
            </li>
          )
        )
      })}
    </ol>
  )
}

function Facts({ details: { task, history }, summary, now }: { details: TaskDetails; summary: TaskSummary; now: Date }) {
  const end = isFinal(summary.state) ? Date.parse(summary.updatedAt) : now.getTime()
  const facts = [
    ['Time', durationLabel(end - Date.parse(task.createdAt))],
    ['Tokens', tokensLabel(summary.usage.tokens)],
    ['Cost', summary.usage.usd === undefined ? '–' : costLabel(summary.usage)],
    ['Workflow', task.workflow],
    ...(task.automation ? [['Kind of work', nameLabel(task.automation)] as const] : []),
    ...(task.reportedBy ? [['Reported by', task.reportedBy] as const] : []),
    ['Branch', task.branch ?? '–'],
    ['Factory version', task.factoryVersion?.slice(0, 7) ?? '–'],
    ...history.flatMap((entry) => (entry.type === 'repo.readable' ? [[`Could read`, `${entry.repo} at ${entry.commit.slice(0, 7)}`] as const] : [])),
  ] as const
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Run</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {facts.map(([name, value]) => (
            <div key={`${name} ${value}`} className="contents">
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
