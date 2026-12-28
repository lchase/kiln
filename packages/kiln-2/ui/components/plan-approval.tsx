import { useState } from 'react'
import { stepsOf, type TicketPlanDetails } from '../../src/plan.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { approvePlan, leavePlan } from '@/lib/api'
import { Link } from '@/lib/router'
import { startLabel } from '@/lib/task-view'

/** Lets a plan with a clear order start, or leaves it for later. */
export function PlanApprovalForm({ details: { plan, tasks, atOnce }, isInInbox = false }: { details: TicketPlanDetails; isInInbox?: boolean }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)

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
        {startLabel(stepsOf(plan, tasks), atOnce)} You still approve each task's work and merge each pull request. If the order is wrong, change the files and add the folder again.
      </p>
      {isInInbox && (
        <Button asChild variant="outline" className="self-start">
          <Link href={`/plans/${plan.id}`}>See what runs when</Link>
        </Button>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>The plan hasn't started</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!plan.later && (
          <Button variant="outline" disabled={sending} onClick={() => void send(() => leavePlan(plan.id))}>
            Not now
          </Button>
        )}
        <Button disabled={sending} onClick={() => void send(() => approvePlan(plan.id, plan.updatedAt))}>
          Approve and start
        </Button>
      </div>
    </div>
  )
}
