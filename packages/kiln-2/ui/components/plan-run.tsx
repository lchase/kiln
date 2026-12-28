import { useState, type FormEvent, type MouseEvent } from 'react'
import type { TicketPlanDetails } from '../../src/plan.js'
import { isFinal, needsYou } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { endPlan, goOnPlan, limitPlan, pausePlan, useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { costLabel, endLabel, whenLabel } from '@/lib/task-view'

/** An amount of dollars as you typed it. Undefined when it is empty, NaN when it is none. */
export const dollars = (text: string): number | undefined => {
  const amount = text.trim().replace(/^\$/, '')
  if (amount === '') return undefined
  return /^\d+(\.\d+)?$/.test(amount) && Number(amount) > 0 ? Number(amount) : Number.NaN
}

export function SpendLimitField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const isWrong = Number.isNaN(dollars(value))
  return (
    <Field data-invalid={isWrong || undefined} className="max-w-sm">
      <FieldLabel htmlFor={id}>Spending limit in dollars</FieldLabel>
      <Input id={id} inputMode="decimal" placeholder="No limit" value={value} aria-invalid={isWrong} aria-describedby={`${id}-help`} onChange={(event) => onChange(event.target.value)} />
      <FieldDescription id={`${id}-help`}>{isWrong ? 'Write a number above 0, or nothing for no limit.' : "Kiln pauses the plan at this amount. Agents that run by then still finish, so it can cost a little more. With a Claude plan, dollars are an estimate and not a bill."}</FieldDescription>
    </Field>
  )
}

/** Pause, go on and end, for a plan that runs. */
export function PlanActions({ details: { plan, tasks } }: { details: TicketPlanDetails }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)
  const [isOpen, setOpen] = useState(false)

  const send = async (action: () => Promise<unknown>) => {
    setSending(true)
    setProblem(undefined)
    try {
      await action()
      setOpen(false)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  const end = (event: MouseEvent) => {
    // The dialog stays until it is known whether this worked.
    event.preventDefault()
    void send(() => endPlan(plan.id))
  }

  return (
    <>
      {problem && !isOpen && (
        <span role="alert" className="text-sm text-destructive">
          {problem}
        </span>
      )}
      {plan.paused?.why === 'you' && (
        <Button disabled={sending} onClick={() => void send(() => goOnPlan(plan.id))}>
          Go on
        </Button>
      )}
      {!plan.paused && (
        <Button variant="outline" disabled={sending} onClick={() => void send(() => pausePlan(plan.id))}>
          Pause plan
        </Button>
      )}
      <AlertDialog open={isOpen} onOpenChange={setOpen}>
        <AlertDialogTrigger asChild>
          <Button variant="outline">End plan</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>End this plan for good?</AlertDialogTitle>
            <AlertDialogDescription>{endLabel(plan, tasks)}</AlertDialogDescription>
          </AlertDialogHeader>
          {problem && (
            <Alert variant="destructive">
              <AlertTitle>The plan wasn't ended</AlertTitle>
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={sending} onClick={end}>
              End plan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** What the plan may cost. Raising the limit lets a plan that used it up go on. */
export function PlanLimitForm({ details: { plan, usage } }: { details: TicketPlanDetails }) {
  const [value, setValue] = useState(plan.spendLimit === undefined ? '' : String(plan.spendLimit))
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)
  const isReached = plan.paused?.why === 'limit'
  const limit = dollars(value)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setSending(true)
    setProblem(undefined)
    try {
      await limitPlan(plan.id, limit ?? null)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }

  return (
    <form className="flex flex-col gap-4 text-sm" onSubmit={(event) => void save(event)}>
      <p>
        {costLabel(usage)} spent{plan.spendLimit !== undefined && ` of $${plan.spendLimit.toFixed(2)}`}.{isReached && ' No new agent starts until you raise the limit or remove it.'}
      </p>
      <SpendLimitField id={`limit-${plan.id}`} value={value} onChange={setValue} />
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>The limit wasn't saved</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" variant={isReached ? 'default' : 'outline'} className="self-start" disabled={sending || Number.isNaN(limit) || limit === plan.spendLimit}>
        {isReached ? 'Save and go on' : 'Save'}
      </Button>
    </form>
  )
}

/** The tasks of a plan that can't go on without you. */
export function PlanWaiting({ details: { plan, tasks } }: { details: TicketPlanDetails }) {
  const waiting = plan.tickets.flatMap(({ key }) => tasks[key] ?? []).filter(({ state, turn }) => !isFinal(state) && (needsYou(state) || turn?.who === 'you'))
  if (waiting.length === 0) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Waiting on you</h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {waiting.map(({ id, title, reason, turn }) => (
          <li key={id} className="flex flex-col gap-1 p-4">
            <Link href={`/tasks/${id}`} className="font-semibold wrap-anywhere hover:underline">
              {title}
            </Link>
            <span className="line-clamp-3 text-human wrap-anywhere">{turn?.who === 'you' ? turn.why : reason}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** How many events show at first. */
const AT_FIRST = 10

export function PlanHistory({ details: { events } }: { details: TicketPlanDetails }) {
  const now = useNow(60_000)
  const [showsAll, setShowsAll] = useState(false)
  const shown = showsAll ? events : events.slice(0, AT_FIRST)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">What happened</h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {shown.map(({ at, text, by, task }, index) => (
          <li key={events.length - index} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
            <span className="min-w-0 wrap-anywhere">
              {task && (
                <>
                  <Link href={`/tasks/${task.id}`} className="underline underline-offset-4">
                    {task.title}
                  </Link>
                  {': '}
                </>
              )}
              {text}
              {by && ` by ${by}`}
            </span>
            <span className="text-xs text-muted-foreground" title={new Date(at).toLocaleString()}>
              {whenLabel(at, now)}
            </span>
          </li>
        ))}
      </ul>
      {shown.length < events.length && (
        <Button variant="outline" className="self-center" onClick={() => setShowsAll(true)}>
          Show the other {events.length - shown.length}
        </Button>
      )}
    </section>
  )
}
