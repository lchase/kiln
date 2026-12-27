import { useState, type MouseEvent } from 'react'
import { isClear, type PlannedTicket, type TicketPlanDetails } from '../../src/plan.js'
import { keyLabel } from '../../src/task.js'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { Markdown } from '@/components/markdown'
import { BackLink, PageHeader } from '@/components/page-header'
import { PlanOrderForm, UNCLEAR_TITLE } from '@/components/plan-order'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { removePlan, useNow, usePlan, waitsForNothing } from '@/lib/api'
import { Link, navigate } from '@/lib/router'
import { ticketCount, whenLabel } from '@/lib/task-view'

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
  const { plan, order, tasks } = details
  const now = useNow(60_000)
  const { id, title, repo, tickets, leftOut, createdAt } = plan
  return (
    <>
      <PageHeader title={title} above={<BackLink />} actions={<RemoveButton id={id} />}>
        <span className="wrap-anywhere">{repo}</span>
        <span>{ticketCount(tickets.length)}, none started</span>
        <span>Added {whenLabel(createdAt, now)}</span>
      </PageHeader>
      {isClear(order) ? (
        <p className="max-w-[70ch] text-[15px] leading-6">The order is clear. Kiln can't start a plan yet. If something is wrong, change the files and add the folder again.</p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{UNCLEAR_TITLE}</CardTitle>
          </CardHeader>
          <CardContent>
            <PlanOrderForm details={details} />
          </CardContent>
        </Card>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Tickets</h2>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50">
          {tickets.map((ticket) => (
            <li key={ticket.key} className="p-4">
              <Ticket ticket={ticket} details={details} />
            </li>
          ))}
        </ul>
      </section>
      {leftOut.length > 0 && (
        <section className="flex flex-col gap-3 text-sm">
          <h2 className="text-base font-semibold">Left out</h2>
          <p>These files aren't tickets. A ticket has a number in front of its name, or a "Blocked by" line.</p>
          <ul className="flex list-disc flex-col gap-1 pl-5 font-mono wrap-anywhere">
            {leftOut.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Ticket({ ticket, details: { plan, order, tasks } }: { ticket: PlannedTicket; details: TicketPlanDetails }) {
  const { key, file, title, text, blockedBy } = ticket
  const why = order.unclear.find((unclear) => unclear.key === key)?.why ?? []
  const isYourAnswer = plan.waitsForNothing?.includes(key) ?? false
  const own = tasks[key]
  return (
    <Fold
      title={
        <span className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold">{title}</span>
          <span className="font-mono text-xs text-muted-foreground">{file}</span>
          {blockedBy.length > 0 && <span>Waits for {blockedBy.map((blocker) => nameOf(blocker, plan.tickets, tasks)).join(', ')}</span>}
          {blockedBy.length === 0 && why.length === 0 && <span className="text-muted-foreground">Waits for nothing{isYourAnswer && ', as you said'}</span>}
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
            Kiln already has it as{' '}
            <Link href={`/tasks/${own.id}`} className="underline underline-offset-4">
              task {own.id}
            </Link>
          </p>
        )}
        {isYourAnswer && <TakeBack planId={plan.id} ticket={key} />}
        <Markdown text={text} />
      </div>
    </Fold>
  )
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

function nameOf(key: string, tickets: PlannedTicket[], tasks: TicketPlanDetails['tasks']): string {
  const inside = tickets.find((ticket) => ticket.key === key)
  if (inside) return inside.title
  const task = tasks[key]
  return task ? `${task.title} (task ${task.id}, not in this plan)` : `${keyLabel(key)} (not in this plan)`
}

/** Removing it can't be undone, so it asks once more. */
function RemoveButton({ id }: { id: number }) {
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
          <AlertDialogDescription>Your files stay as they are, and you can add the folder again.</AlertDialogDescription>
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
