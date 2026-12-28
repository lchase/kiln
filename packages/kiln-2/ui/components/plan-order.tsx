import { useState } from 'react'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { isClear, orderPrompt, START_QUESTION, type TicketPlanDetails, type TicketPlanSummary } from '../../src/plan.js'
import { Loading } from '@/components/loading'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { PlanApprovalForm } from '@/components/plan-approval'
import { checkPlan, usePlan, waitsForNothing } from '@/lib/api'
import { Link } from '@/lib/router'

export const UNCLEAR_TITLE = "The order of these tickets isn't clear"

/** What keeps the order from being clear, and what you can do about it. */
export function PlanOrderForm({ details: { plan, order } }: { details: TicketPlanDetails }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState<string>()
  const [isCopied, setCopied] = useState(false)
  const prompt = orderPrompt(plan, order)

  const send = async (action: () => Promise<unknown>) => {
    setSending(true)
    setProblem(undefined)
    setNote(undefined)
    try {
      await action()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  const checkAgain = () =>
    send(async () => {
      if (!isClear((await checkPlan(plan.id)).order)) setNote("Kiln read the files again. The order still isn't clear.")
    })
  const copy = async () => {
    await navigator.clipboard.writeText(prompt)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="flex flex-col gap-5 text-sm">
      <p>Nothing starts until every ticket says what it waits for, or that it waits for nothing. Kiln doesn't guess.</p>
      <ul className="flex flex-col divide-y">
        {order.unclear.map(({ key, file, title, why, saysNothing }) => (
          <li key={key} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0">
            <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1 wrap-anywhere">
              <span className="font-semibold">{title}</span>
              <span className="font-mono text-xs text-muted-foreground">{file}</span>
              {why.map((reason) => (
                <span key={reason}>{reason}.</span>
              ))}
            </div>
            {saysNothing && (
              <Button variant="outline" size="sm" disabled={sending} aria-label={`${title} waits for nothing`} onClick={() => void send(() => waitsForNothing(plan.id, key, true))}>
                Waits for nothing
              </Button>
            )}
          </li>
        ))}
        {order.loops.map((loop) => (
          <li key={loop} className="py-3 wrap-anywhere first:pt-0">
            {loop}
          </li>
        ))}
      </ul>
      <Field>
        <FieldLabel htmlFor={`prompt-${plan.id}`}>For the Claude that writes your tickets</FieldLabel>
        <Textarea id={`prompt-${plan.id}`} readOnly value={prompt} className="max-h-60" aria-describedby={`prompt-${plan.id}-help`} />
        <FieldDescription id={`prompt-${plan.id}-help`}>
          {plan.path ? (
            <>
              Once the files are changed, check again. Kiln reads them from <span className="font-mono wrap-anywhere">{plan.path}</span>.
            </>
          ) : (
            <>
              Once the files are changed,{' '}
              <Link href="/tasks/new" className="underline underline-offset-4">
                add the folder again
              </Link>
              .
            </>
          )}
        </FieldDescription>
      </Field>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      {note && <p role="status">{note}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" onClick={() => void copy().catch(() => setProblem("The browser didn't let Kiln copy the text. Select it and copy it yourself."))}>
          {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
          {isCopied ? 'Copied' : 'Copy prompt'}
        </Button>
        {plan.path && (
          <Button disabled={sending} onClick={() => void checkAgain()}>
            Check again
          </Button>
        )}
      </div>
    </div>
  )
}

/** A plan that needs you, as the Inbox shows it. */
export function PlanToAnswer({ summary: { id, title } }: { summary: TicketPlanSummary }) {
  const { data, error } = usePlan(id)
  if (!data) {
    return error ? (
      <Alert variant="destructive">
        <AlertTitle>The plan couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Loading />
    )
  }
  const isAnswered = data.plan.approved !== undefined || (isClear(data.order) && data.plan.later)
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-base leading-snug wrap-anywhere">{isAnswered ? 'This no longer needs you' : isClear(data.order) ? START_QUESTION : UNCLEAR_TITLE}</CardTitle>
        <CardDescription>
          <Link href={`/plans/${id}`} className="underline underline-offset-4">
            {title}
          </Link>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {data.plan.approved ? (
          <p className="text-sm">{data.plan.approved.by} approved this plan.</p>
        ) : isAnswered ? (
          <p className="text-sm">You left this plan for later. You can still approve it on its page.</p>
        ) : isClear(data.order) ? (
          <PlanApprovalForm details={data} isInInbox />
        ) : (
          <PlanOrderForm details={data} />
        )}
      </CardContent>
    </Card>
  )
}
