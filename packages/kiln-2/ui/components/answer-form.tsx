import { useId, useState } from 'react'
import type { Answer } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { answerApproval } from '@/lib/api'

interface AnswerFormProps {
  taskId: number
  approval: string
  /** Called once the answer is saved. */
  onAnswered?: () => void
}

export function AnswerForm({ taskId, approval, onAnswered }: AnswerFormProps) {
  const id = useId()
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()

  const send = async (answer: Answer) => {
    if (answer === 'reject' && note.trim() === '') {
      setProblem('Say in the note why you reject it.')
      return
    }
    setSending(true)
    setProblem(undefined)
    try {
      await answerApproval(taskId, { approval, answer, note })
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <FieldGroup className="gap-4">
      <Field>
        <FieldLabel htmlFor={id}>Note</FieldLabel>
        <Textarea id={id} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${id}-help`} />
        <FieldDescription id={`${id}-help`}>
          The next agent reads it if you approve. If you reject, the task ends and this is kept as the reason.
        </FieldDescription>
      </Field>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>Your answer wasn't saved</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={() => void send('reject')}>
          Reject
        </Button>
        <Button disabled={sending} onClick={() => void send('approve')}>
          Approve
        </Button>
      </div>
    </FieldGroup>
  )
}
