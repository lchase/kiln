import { useId, useState } from 'react'
import type { Criterion, Finding } from '../../src/review.js'
import type { Answer } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { answerApproval, useMainNews } from '@/lib/api'
import { noteWith } from '@/lib/review-view'
import { mainLabel } from '@/lib/task-view'

interface AnswerFormProps {
  taskId: number
  approval: string
  /** Criteria without proof. Approving anyway needs a reason. */
  unproven?: Criterion[]
  /** Findings to fix, added to your note when you send the work back. */
  picked?: Finding[]
  /** Called once the answer is saved. */
  onAnswered?: () => void
}

export function AnswerForm({ taskId, approval, unproven = [], picked = [], onAnswered }: AnswerFormProps) {
  const id = useId()
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()

  const { data } = useMainNews(taskId)
  const main = data?.news && mainLabel(data.news)

  const send = async (answer: Answer) => {
    const full = answer === 'revise' ? noteWith(note, picked) : note
    if (full.trim() === '' && (answer !== 'approve' || unproven.length > 0)) {
      setProblem(
        answer === 'reject' ? 'Say in the note why you reject it.' : answer === 'revise' ? 'Say in the note what should change.' : 'Say in the note why you approve it although not everything is proven.',
      )
      return
    }
    setSending(true)
    setProblem(undefined)
    try {
      await answerApproval(taskId, { approval, answer, note: full })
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
          The next agent reads it. Send back has the work done again, and Reject ends the task. Both need a note
          {unproven.length > 0 && ', and so does Approve while something is unproven'}.
        </FieldDescription>
      </Field>
      {main && (
        <Alert variant="changes">
          <AlertTitle className="wrap-anywhere">{main.title}</AlertTitle>
          <AlertDescription className="wrap-anywhere">{main.text}</AlertDescription>
        </Alert>
      )}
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
        <Button variant="outline" disabled={sending} onClick={() => void send('revise')}>
          {picked.length === 0 ? 'Send back' : `Send back with ${picked.length === 1 ? '1 finding' : `${picked.length} findings`}`}
        </Button>
        <Button disabled={sending} onClick={() => void send('approve')}>
          Approve
        </Button>
      </div>
    </FieldGroup>
  )
}
