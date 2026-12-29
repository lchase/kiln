import { useState } from 'react'
import { readyPrompt, stepsOf, uncheckedIn, unreadyIn, type TicketPlanDetails } from '../../src/plan.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { PlanPrompt } from '@/components/plan-prompt'
import { dollars, SpendLimitField } from '@/components/plan-run'
import { approvePlan, checkTickets, leavePlan } from '@/lib/api'
import { Link } from '@/lib/router'
import { startLabel, ticketCheckLabel, ticketCount } from '@/lib/task-view'

/** Lets a plan with a clear order start, or leaves it for later. */
export function PlanApprovalForm({ details: { plan, tasks, atOnce, canCheck }, isInInbox = false }: { details: TicketPlanDetails; isInInbox?: boolean }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)
  const [limit, setLimit] = useState('')
  const unchecked = uncheckedIn(plan, tasks)
  const unready = unreadyIn(plan)
  const checks = ticketCheckLabel(plan)

  const send = async (action: () => Promise<unknown>) => {
    setSending(true)
    setProblem(undefined)
    try {
      await action()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }

  return (
    <div className="flex flex-col gap-5 text-sm">
      <p className="max-w-[70ch] text-[15px] leading-6">
        {startLabel(stepsOf(plan, tasks), atOnce)} You still approve each task's work and merge each pull request. {plan.source ? 'If the order is wrong, change the issues.' : 'If the order is wrong, change the files and add the folder again.'}
      </p>
      {typeof plan.start === 'object' && !plan.start.byYou && <p className="max-w-[70ch]">It doesn't start by itself. {plan.start.asks}</p>}
      {checks && <p role="status">{checks}</p>}
      {unready.length > 0 && (
        <>
          <ul className="flex flex-col divide-y">
            {unready.map(({ ticket: { key, title, file }, missing }) => (
              <li key={key} className="flex flex-col gap-1 py-3 wrap-anywhere first:pt-0">
                <span className="font-semibold">{title}</span>
                <span className="font-mono text-xs text-muted-foreground">{file}</span>
                {missing.map((what) => (
                  <span key={what}>{what}</span>
                ))}
              </li>
            ))}
          </ul>
          <PlanPrompt plan={plan} prompt={readyPrompt(plan)} unchanged="Kiln read the files again. These tickets haven't changed." />
        </>
      )}
      {canCheck && unchecked.length > 0 && (
        <div className="flex flex-col items-start gap-2">
          <Button variant="outline" disabled={sending} onClick={() => void send(() => checkTickets(plan.id))}>
            {unchecked.length === plan.tickets.length ? 'Check the tickets first' : `Check ${ticketCount(unchecked.length)}`}
          </Button>
          <p className="text-muted-foreground">One agent for each ticket says what is missing, before anything is built. That uses some of your Claude plan.</p>
        </div>
      )}
      {isInInbox && (
        <Button asChild variant="outline" className="self-start">
          <Link href={`/plans/${plan.id}`}>See what runs when</Link>
        </Button>
      )}
      <SpendLimitField id={`limit-${plan.id}`} value={limit} onChange={setLimit} />
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!plan.later && (
          <Button variant="outline" disabled={sending} onClick={() => void send(() => leavePlan(plan.id))}>
            Not now
          </Button>
        )}
        <Button disabled={sending || Number.isNaN(dollars(limit))} onClick={() => void send(() => approvePlan(plan.id, plan.updatedAt, dollars(limit)))}>
          Approve and start
        </Button>
      </div>
    </div>
  )
}
