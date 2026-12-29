import { useId, useState } from 'react'
import { SCHEDULE, type HistoryEntry, type Task } from '../../src/task.js'
import { SUGGESTION } from '../../src/suggested.js'
import { CancelButton } from '@/components/cancel-button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { acceptTicket } from '@/lib/api'
import { sourceLabel } from '@/lib/task-view'

interface TicketFormProps {
  task: Pick<Task, 'id' | 'source' | 'dedupeKey' | 'url' | 'pull'>
  unready: Extract<HistoryEntry, { type: 'ticket.unready' }>
  /** Whether the page has no other way to end the task. */
  canEnd?: boolean
  /** Called once Kiln has taken it. */
  onAnswered?: () => void
}

/** What a ticket lacks, and what you can do about it. */
export function TicketForm({ task, unready: { visit, missing }, canEnd, onAnswered }: TicketFormProps) {
  const id = useId()
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()

  const send = async () => {
    setSending(true)
    setProblem(undefined)
    try {
      await acceptTicket(task.id, { visit, note })
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm wrap-anywhere">
        {missing.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <p className="text-sm">
        {task.source === 'manual' || task.source === SCHEDULE || task.source === SUGGESTION ? (
          'Write what is missing in the note, then send the ticket on.'
        ) : task.source === 'markdown' ? (
          `Change ${sourceLabel(task)}, then add it again as a new task, and Kiln checks it again. Or send it on as it is.`
        ) : (
          <>
            Change{' '}
            {task.url ? (
              <a href={task.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                {sourceLabel(task)}
              </a>
            ) : (
              sourceLabel(task)
            )}{' '}
            and Kiln checks it again by itself, within about a minute. Or send it on as it is.
          </>
        )}
      </p>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={id}>Note</FieldLabel>
          <Textarea id={id} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${id}-help`} />
          <FieldDescription id={`${id}-help`}>Every later agent reads it. Without one, they fill the gaps themselves.</FieldDescription>
        </Field>
        {problem && (
          <Alert variant="destructive">
            <AlertTitle>The ticket wasn't sent on</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {canEnd && <CancelButton id={task.id} label="End task" onCancelled={onAnswered} />}
          <Button disabled={sending} onClick={() => void send()}>
            Send it on
          </Button>
        </div>
      </FieldGroup>
    </div>
  )
}
