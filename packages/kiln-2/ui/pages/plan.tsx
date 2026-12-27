import { useState, type MouseEvent } from 'react'
import type { PlannedTicket, TicketPlanDetails } from '../../src/plan.js'
import { keyLabel } from '../../src/task.js'
import { Fold } from '@/components/fold'
import { Loading } from '@/components/loading'
import { Markdown } from '@/components/markdown'
import { BackLink, PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { removePlan, useNow, usePlan } from '@/lib/api'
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

export function Plan({ details: { plan, tasks } }: { details: TicketPlanDetails }) {
  const now = useNow(60_000)
  const { id, title, repo, tickets, leftOut, createdAt } = plan
  return (
    <>
      <PageHeader title={title} above={<BackLink />} actions={<RemoveButton id={id} />}>
        <span className="wrap-anywhere">{repo}</span>
        <span>{ticketCount(tickets.length)}, none started</span>
        <span>Added {whenLabel(createdAt, now)}</span>
      </PageHeader>
      <p className="max-w-[70ch] text-[15px] leading-6">
        This is how Kiln reads your tickets. It can't start a plan yet. If something is wrong, change the files and add the folder again.
      </p>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Tickets</h2>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50">
          {tickets.map((ticket) => (
            <li key={ticket.key} className="p-4">
              <Ticket ticket={ticket} tickets={tickets} tasks={tasks} />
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

function Ticket({ ticket, tickets, tasks }: { ticket: PlannedTicket; tickets: PlannedTicket[]; tasks: TicketPlanDetails['tasks'] }) {
  const { key, file, title, text, blockedBy, unplaced } = ticket
  const own = tasks[key]
  return (
    <Fold
      title={
        <span className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold">{title}</span>
          <span className="font-mono text-xs text-muted-foreground">{file}</span>
          {blockedBy.length > 0 && <span>Waits for {blockedBy.map((blocker) => nameOf(blocker, tickets, tasks)).join(', ')}</span>}
          {unplaced.map(({ words, why }) => (
            <span key={words} className="text-changes">
              It says it is blocked by "{words}". {why}.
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
        <Markdown text={text} />
      </div>
    </Fold>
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
