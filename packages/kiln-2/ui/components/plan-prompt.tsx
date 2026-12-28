import { useState } from 'react'
import { CheckIcon, CopyIcon } from 'lucide-react'
import type { TicketPlan } from '../../src/plan.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { checkPlan } from '@/lib/api'
import { Link } from '@/lib/router'

/** Has the Claude that writes your tickets correct them, and Kiln read them again. `unchanged` is said when that solved nothing. */
export function PlanPrompt({ plan, prompt, unchanged }: { plan: TicketPlan; prompt: string; unchanged: string }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState<string>()
  const [isCopied, setCopied] = useState(false)

  // When it did solve something, this is gone or has another prompt.
  const checkAgain = async () => {
    setSending(true)
    setProblem(undefined)
    setNote(undefined)
    try {
      await checkPlan(plan.id)
      setNote(unchanged)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  const copy = async () => {
    await navigator.clipboard.writeText(prompt)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="flex flex-col gap-5">
      <Field>
        <FieldLabel htmlFor={`prompt-${plan.id}`}>For the Claude that writes your tickets</FieldLabel>
        <Textarea id={`prompt-${plan.id}`} readOnly value={prompt} className="max-h-60" aria-describedby={`prompt-${plan.id}-help`} />
        <FieldDescription id={`prompt-${plan.id}-help`}>
          {plan.source ? (
            'Once the issues are changed, this page follows within about a minute.'
          ) : plan.path ? (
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
          <Button variant="outline" disabled={sending} onClick={() => void checkAgain()}>
            Check again
          </Button>
        )}
      </div>
    </div>
  )
}
