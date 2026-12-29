import { useState } from 'react'
import type { TicketPlan, TicketPlanSummary } from '../../src/plan.js'
import { Button } from '@/components/ui/button'
import { approvePlan, leavePlan, seenPlan, useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { ticketCount, whenLabel } from '@/lib/task-view'

function useSend() {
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
  return { problem, sending, send }
}

/** The last moment to look at a plan that needs no approval. */
export function StartsAlone({ plan }: { plan: TicketPlan }) {
  const { problem, sending, send } = useSend()
  return (
    <div className="flex flex-col gap-5 text-sm">
      <p className="max-w-[70ch] text-[15px] leading-6">Every ticket says what it waits for. Kiln starts the plan once its issues haven't changed for two minutes. You still approve each task's work and merge each pull request.</p>
      {problem && (
        <span role="alert" className="text-destructive">
          {problem}
        </span>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={() => void send(() => leavePlan(plan.id))}>
          Not now
        </Button>
        <Button disabled={sending} onClick={() => void send(() => approvePlan(plan.id, plan.updatedAt))}>
          Start now
        </Button>
      </div>
    </div>
  )
}

/** In the Inbox until you say that you know. It asks nothing, so it isn't counted there. */
export function StartedAlone({ plans }: { plans: TicketPlanSummary[] }) {
  if (plans.length === 0) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Started by itself</h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {plans.map((plan) => (
          <StartedPlan key={plan.id} plan={plan} />
        ))}
      </ul>
    </section>
  )
}

function StartedPlan({ plan: { id, title, repo, tickets, startedAlone = '' } }: { plan: TicketPlanSummary }) {
  const now = useNow(60_000)
  const { problem, sending, send } = useSend()
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <Link href={`/plans/${id}`} className="font-semibold wrap-anywhere hover:underline">
          {title}
        </Link>
        <span className="text-xs text-muted-foreground wrap-anywhere">
          {repo} · Plan with {ticketCount(tickets)} · {whenLabel(startedAlone, now)}
        </span>
        {problem && (
          <span role="alert" className="text-destructive">
            {problem}
          </span>
        )}
      </div>
      <Button variant="outline" size="sm" disabled={sending} aria-label={`OK, I know that ${title} started`} onClick={() => void send(() => seenPlan(id))}>
        OK
      </Button>
    </li>
  )
}
