import { useState, type ReactNode } from 'react'
import { asPlan, isClear, orderPrompt, ticketWord, type LostBlocker, type TicketPlanDetails } from '../../src/plan.js'
import { PlanPrompt } from '@/components/plan-prompt'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { answerLost, leaveChanges, takeOverChanges, waitsForNothing } from '@/lib/api'
import { Link } from '@/lib/router'
import { keyNames } from '@/lib/task-view'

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
  const alert = problem && (
    <Alert variant="destructive">
      <AlertTitle>That didn't work</AlertTitle>
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  )
  return { send, sending, alert }
}

function Entry({ title, file, children }: { title: string; file: string; children?: ReactNode }) {
  return (
    <li className="flex flex-col gap-1 py-3 wrap-anywhere first:pt-0">
      <span className="font-semibold">{title}</span>
      <span className="font-mono text-xs text-muted-foreground">{file}</span>
      {children}
    </li>
  )
}

function Entries({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="flex flex-col divide-y">{children}</ul>
    </div>
  )
}

/** What the files of a running plan say now, and whether Kiln is to do that. */
export function PlanChangesForm({ details: { plan, changes, tasks } }: { details: TicketPlanDetails }) {
  const { send, sending, alert } = useSend()
  const { next } = plan
  if (!changes || !next) return null
  const { added, changed, dropped, order } = changes
  const isUnclear = (key: string) => order.unclear.some((ticket) => ticket.key === key)
  const names = (keys: string[]) => keyNames(keys, [...next.tickets, ...plan.tickets], tasks)
  return (
    <div className="flex flex-col gap-5 text-sm">
      <p className="max-w-[70ch] text-[15px] leading-6">Tasks that these changes are about don't start until you answer. Everything else in the plan goes on.</p>
      {added.length > 0 && (
        <Entries title="New">
          {added.map(({ key, title, file, blockedBy }) => (
            <Entry key={key} title={title} file={file}>
              {!isUnclear(key) && <span>{blockedBy.length > 0 ? `Waits for ${names(blockedBy)}` : 'Waits for nothing'}</span>}
            </Entry>
          ))}
        </Entries>
      )}
      {changed.length > 0 && (
        <Entries title="Changed">
          {changed.map(({ ticket: { key, title, file, blockedBy }, hasNewOrder, hasStarted, isChecked }) => (
            <Entry key={key} title={title} file={file}>
              {isChecked ? (
                <span>Its task waits because the ticket wasn't ready. An agent checks the ticket again</span>
              ) : hasStarted ? (
                <span className="text-muted-foreground">Work on it has begun, so its task goes on with what the {ticketWord(plan)} said before</span>
              ) : (
                !isUnclear(key) && <span>{hasNewOrder ? (blockedBy.length > 0 ? `Now waits for ${names(blockedBy)}` : 'Now waits for nothing') : 'Has another text or title'}</span>
              )}
            </Entry>
          ))}
        </Entries>
      )}
      {dropped.length > 0 && (
        <Entries title="Gone">
          {dropped.map(({ ticket: { key, title, file }, hasStarted }) => (
            <Entry key={key} title={title} file={file}>
              <span className={hasStarted ? 'text-muted-foreground' : undefined}>{hasStarted ? 'Work on it has begun, so its task goes on' : 'Its task is cancelled'}</span>
            </Entry>
          ))}
        </Entries>
      )}
      {!isClear(order) && (
        <>
          <Entries title="Not clear yet">
            {order.unclear.map(({ key, title, file, why, saysNothing }) => (
              <Entry key={key} title={title} file={file}>
                {why.map((reason) => (
                  <span key={reason} className="text-changes">
                    {reason}.
                  </span>
                ))}
                {saysNothing && (
                  <Button variant="outline" size="sm" className="mt-1 self-start" disabled={sending} aria-label={`${title} waits for nothing`} onClick={() => void send(() => waitsForNothing(plan.id, key, true))}>
                    Waits for nothing
                  </Button>
                )}
              </Entry>
            ))}
            {order.loops.map((loop) => (
              <li key={loop} className="py-3 text-changes wrap-anywhere first:pt-0">
                {loop}
              </li>
            ))}
          </Entries>
          <PlanPrompt plan={plan} prompt={orderPrompt(asPlan(plan, next), order)} unchanged="Kiln read the files again. The order still isn't clear." />
        </>
      )}
      {alert}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={() => void send(() => leaveChanges(plan.id))}>
          Leave the plan as it was
        </Button>
        <Button disabled={sending || !isClear(order)} onClick={() => void send(() => takeOverChanges(plan.id, next.at))}>
          Take over the changes
        </Button>
      </div>
    </div>
  )
}

/** One question for everything that waits for something that came to nothing. */
export function LostForm({ details: { plan, tasks }, lost: { key, task, behind } }: { details: TicketPlanDetails; lost: LostBlocker }) {
  const { send, sending, alert } = useSend()
  const isOne = behind.length === 1
  return (
    <div className="flex flex-col gap-5 text-sm">
      <p className="max-w-[70ch] text-[15px] leading-6">
        <Link href={`/tasks/${task.id}`} className="underline underline-offset-4">
          {task.title}
        </Link>{' '}
        was {task.state}
        {task.reason && `: ${task.reason}`}. Waiting for it: {keyNames(behind, plan.tickets, tasks)}.
      </p>
      <p className="max-w-[70ch]">
        Go on without it when that work was done some other way, or isn't needed. {isOne ? 'The ticket' : 'Each ticket'} then only waits for what else it names. Otherwise, cancel {isOne ? 'it' : 'them'} too. That can't be undone.
      </p>
      {alert}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={() => void send(() => answerLost(plan.id, key, 'cancel'))}>
          {isOne ? 'Cancel this ticket too' : `Cancel these ${behind.length} too`}
        </Button>
        <Button disabled={sending} onClick={() => void send(() => answerLost(plan.id, key, 'go on'))}>
          Go on without it
        </Button>
      </div>
    </div>
  )
}
