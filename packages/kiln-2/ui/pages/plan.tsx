import { useState, type MouseEvent } from 'react'
import { isClear, missingReleases, openBlockers, reposOf, stepsOf, ticketWord, type PlannedTicket, type TicketCheck, type TicketPlanDetails } from '../../src/plan.js'
import { isFinal } from '../../src/task.js'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { Markdown } from '@/components/markdown'
import { BackLink, PageHeader } from '@/components/page-header'
import { PlanGraph } from '@/components/plan-graph'
import { PlanActions, PlanHistory, PlanLimitForm, PlanWaiting } from '@/components/plan-run'
import { PlanQuestion } from '@/components/plan-question'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { checkPlan, removePlan, useNow, usePlan, waitsForNothing } from '@/lib/api'
import { stepLabel } from '@/lib/plan-graph'
import { Link, navigate } from '@/lib/router'
import { cn } from '@/lib/utils'
import { costLabel, keyNames, progressLabel, stateLabel, stateTone, ticketCount, whenLabel } from '@/lib/task-view'

export function PlanPage({ id }: { id: number }) {
  const { data, error } = usePlan(id)
  if (data) return <Plan details={data} />
  if (!error) return <Loading />
  return (
    <>
      <PageHeader title="Plan" above={<BackLink />} />
      <Alert variant="destructive">
        <AlertTitle>The plan couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    </>
  )
}

export function Plan({ details }: { details: TicketPlanDetails }) {
  const { plan, order, tasks, usage } = details
  const now = useNow(60_000)
  const { id, title, repo, tickets, leftOut, createdAt, approved } = plan
  const own = tickets.flatMap(({ key }) => tasks[key] ?? [])
  const isRunning = approved !== undefined && !plan.ended && own.some(({ state }) => !isFinal(state))
  // The order counted when you approved it. What happens to a task later is told by the task.
  const steps = approved || isClear(order) ? stepsOf(plan, tasks) : undefined
  return (
    <>
      <PageHeader title={title} above={<BackLink />} actions={isRunning ? <PlanActions details={details} /> : (!plan.source || plan.source.isGone) && <RemoveButton id={id} isApproved={approved !== undefined} />}>
        {plan.source?.url ? (
          <a href={plan.source.url} target="_blank" rel="noreferrer" className="wrap-anywhere underline underline-offset-4">
            {plan.source.key}
          </a>
        ) : (
          <span className="wrap-anywhere">{repo}</span>
        )}
        {plan.paused && <span className={plan.paused.why === 'limit' ? 'text-human' : undefined}>Paused</span>}
        {plan.ended && <span>Ended by {plan.ended.by}</span>}
        <span>{approved ? progressLabel(own) : `${ticketCount(tickets.length)}, none started`}</span>
        {usage.tokens > 0 && <span className="tabular-nums">{costLabel(usage)} spent</span>}
        <span>Added {whenLabel(createdAt, now)}</span>
        {approved && (
          <span>
            {approved.byItself ? 'Started by itself' : `Approved by ${approved.by}`} {whenLabel(approved.at, now)}
          </span>
        )}
      </PageHeader>
      <PlanQuestion details={details} />
      {plan.paused?.why === 'you' && <p className="max-w-[70ch] text-[15px] leading-6">This plan is paused. Stages that were running go on to their end, and no new one starts until you press Go on.</p>}
      {approved && <PlanWaiting details={details} />}
      {steps && steps.length > 1 && (
        <section className="hidden flex-col gap-3 md:flex">
          <h2 className="text-base font-semibold">What runs when</h2>
          <PlanGraph details={details} steps={steps} />
        </section>
      )}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Tickets</h2>
          {approved && !plan.ended && plan.path && <ReadAgain id={id} />}
        </div>
        {steps ? (
          steps.map((step, at) => step.tickets.length > 0 && (
            <div key={at} className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{stepLabel(at, approved !== undefined)}</h3>
              <Tickets tickets={step.tickets} details={details} />
            </div>
          ))
        ) : (
          <Tickets tickets={tickets} details={details} />
        )}
      </section>
      {approved && <PlanHistory details={details} />}
      {isRunning && plan.paused?.why !== 'limit' && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">Spending limit</h2>
          <PlanLimitForm key={plan.spendLimit} details={details} />
        </section>
      )}
      {leftOut.length > 0 && (
        <section className="flex flex-col gap-3 text-sm">
          <h2 className="text-base font-semibold">Left out</h2>
          <p>{plan.source ? 'These sub-issues are closed, so Kiln builds nothing for them.' : 'These files aren\'t tickets. A ticket has a number in front of its name, or a "Blocked by" line.'}</p>
          <ul className={cn('flex list-disc flex-col gap-1 pl-5 wrap-anywhere', !plan.source && 'font-mono')}>
            {leftOut.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Tickets({ tickets, details }: { tickets: PlannedTicket[]; details: TicketPlanDetails }) {
  return (
    <ul className="flex flex-col divide-y rounded-md bg-muted/50">
      {tickets.map((ticket) => (
        <li key={ticket.key} className="p-4">
          <Ticket ticket={ticket} details={details} />
        </li>
      ))}
    </ul>
  )
}

function Ticket({ ticket, details: { plan, order, tasks, said } }: { ticket: PlannedTicket; details: TicketPlanDetails }) {
  const { key, file, title, text, url, repo } = ticket
  const word = ticketWord(plan)
  const why = plan.approved ? [] : (order.unclear.find((unclear) => unclear.key === key)?.why ?? [])
  const blockedBy = openBlockers(ticket, plan.approved, tasks)
  const needsRelease = ticket.needsRelease ?? []
  const missing = missingReleases(plan, key)
  const own = tasks[key]
  // Once it started, that is over. Until then, only what isn't done holds it up.
  const isWaiting = !plan.approved || own?.state === 'blocked'
  const merges = blockedBy.filter((other) => !needsRelease.includes(other) && !(plan.approved && isWaiting && tasks[other]?.state === 'done'))
  const words = said[key] ?? []
  const isYourAnswer = plan.waitsForNothing?.includes(key) ?? false
  const check = own ? undefined : plan.checks?.[key]
  return (
    <Fold
      title={
        <span className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{title}</span>
            {own && <Badge variant={stateTone(own.state)}>{stateLabel(own.state)}</Badge>}
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            {file}
            {reposOf(plan).length > 1 && ` in ${repo ?? plan.repo}`}
          </span>
          {merges.length > 0 && <span>{isWaiting ? 'Waits' : 'Waited'} for {keyNames(merges, plan.tickets, tasks)}</span>}
          {missing.length > 0 && <span>Waits for the release of {keyNames(missing, plan.tickets, tasks)}</span>}
          {needsRelease.map((other) => {
            const release = plan.releases?.[other]
            return (
              release && (
                <span key={other}>
                  The release of {keyNames([other], plan.tickets, tasks)} is out{release.version && ` (${release.version})`}, says {release.by}
                </span>
              )
            )
          })}
          {why.length === 0 && (
            <span className="text-muted-foreground">
              {isYourAnswer ? 'It waits for nothing, as you said' : words.length > 0 ? `Its ${word} says: blocked by ${words.join('; ')}` : `Its ${word} says that nothing blocks it`}
              {words.length > 0 && blockedBy.length === 0 && '. That is done'}
            </span>
          )}
          {ticket.dropped && <span className="text-muted-foreground">{word === 'issue' ? "It isn't in the plan's issue any more" : 'Its file is gone'}. Work on it had begun, so it goes on</span>}
          {check && <CheckLine check={check} />}
          {why.map((reason) => (
            <span key={reason} className="text-changes">
              {reason}.
            </span>
          ))}
        </span>
      }
    >
      <div className="flex flex-col gap-3 pt-3 pl-6">
        {own && (
          <p>
            {plan.approved ? 'This is' : 'Kiln already has it as'}{' '}
            <Link href={`/tasks/${own.id}`} className="underline underline-offset-4">
              task {own.id}
            </Link>
          </p>
        )}
        {url && (
          <p>
            <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              Look at it on GitHub
            </a>
          </p>
        )}
        {isYourAnswer && !plan.approved && <TakeBack planId={plan.id} ticket={key} />}
        <Markdown text={text} />
      </div>
    </Fold>
  )
}

/** For a plan that runs, after you changed its files. */
function ReadAgain({ id }: { id: number }) {
  const [said, setSaid] = useState<string>()
  const read = async () => {
    try {
      const { changes } = await checkPlan(id)
      setSaid(changes ? undefined : 'Nothing has changed.')
    } catch (err) {
      setSaid((err as Error).message)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {said && <span role="status">{said}</span>}
      <Button variant="outline" size="sm" onClick={() => void read()}>
        Read the files again
      </Button>
    </div>
  )
}

function CheckLine({ check }: { check: TicketCheck }) {
  switch (check.state) {
    case 'waiting':
      return <span className="text-muted-foreground">An agent is going to read it</span>
    case 'running':
      return <span className="text-live">An agent is reading it</span>
    case 'failed':
      return <span className="text-destructive">It couldn't be checked: {check.reason}</span>
    case 'done':
      return check.missing.length > 0 ? <span className="text-changes">Not ready: {check.missing.join(' ')}</span> : <span className="text-muted-foreground">Ready, says the agent that read it</span>
  }
}

function TakeBack({ planId, ticket }: { planId: number; ticket: string }) {
  const [problem, setProblem] = useState<string>()
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" size="sm" onClick={() => void waitsForNothing(planId, ticket, false).catch((err: Error) => setProblem(err.message))}>
        Take back that it waits for nothing
      </Button>
      {problem && <span className="text-destructive">{problem}</span>}
    </div>
  )
}

/** Removing it can't be undone, so it asks once more. */
function RemoveButton({ id, isApproved }: { id: number; isApproved: boolean }) {
  const [problem, setProblem] = useState<string>()
  const [removing, setRemoving] = useState(false)

  const remove = async (event: MouseEvent) => {
    // The dialog stays until it is known whether this worked.
    event.preventDefault()
    setRemoving(true)
    setProblem(undefined)
    try {
      await removePlan(id)
      navigate('/')
    } catch (err) {
      setProblem((err as Error).message)
      setRemoving(false)
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline">Remove plan</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this plan?</AlertDialogTitle>
          <AlertDialogDescription>
            {isApproved ? 'Its tasks stay and go on. To stop one, cancel it on its own page. Your files stay as they are.' : 'Your files stay as they are, and you can add the folder again.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem && (
          <Alert variant="destructive">
            <AlertTitle>The plan wasn't removed</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={removing} onClick={(event) => void remove(event)}>
            Remove plan
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
