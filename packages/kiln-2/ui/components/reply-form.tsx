import { useId, useState } from 'react'
import type { HistoryEntry } from '../../src/task.js'
import { CancelButton } from '@/components/cancel-button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { replyToQuestion } from '@/lib/api'

interface ReplyFormProps {
  taskId: number
  asked: Extract<HistoryEntry, { type: 'question.asked' }>
  /** Whether the page has no other way to end the task. */
  canEnd?: boolean
  /** Called once Kiln has taken it. */
  onAnswered?: () => void
}

const OWN = 'own'

/** An agent's question, with its suggestions and room for your own answer. */
export function ReplyForm({ taskId, asked: { visit, options }, canEnd, onAnswered }: ReplyFormProps) {
  const id = useId()
  const [picked, setPicked] = useState<string>('')
  const [own, setOwn] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const answer = picked === OWN ? own.trim() : (options[Number(picked)] ?? '')
  const isReady = picked !== '' && answer !== ''

  const send = async () => {
    setSending(true)
    setProblem(undefined)
    try {
      await replyToQuestion(taskId, { question: visit, answer })
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <FieldGroup className="gap-4">
      <FieldSet>
        <FieldLegend>Your answer</FieldLegend>
        <RadioGroup value={picked} onValueChange={setPicked}>
          {[...options.map((option, index) => [String(index), option] as const), [OWN, 'Something else'] as const].map(([value, label]) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <FieldLabel htmlFor={`${id}-${value}`} className="font-normal wrap-anywhere">
                {label}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      {picked === OWN && (
        <Field>
          <FieldLabel htmlFor={`${id}-text`}>In your own words</FieldLabel>
          <Textarea id={`${id}-text`} autoFocus value={own} onChange={(event) => setOwn(event.target.value)} />
        </Field>
      )}
      <FieldDescription>The same stage goes on from where it stopped. Every later stage sees your answer too.</FieldDescription>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>Your answer wasn't saved</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {canEnd && <CancelButton id={taskId} label="End task" onCancelled={onAnswered} />}
        <Button disabled={sending || !isReady} onClick={() => void send()}>
          Answer
        </Button>
      </div>
    </FieldGroup>
  )
}
