import { useId, useState } from 'react'
import { endedDifferently, repeatedChecks, repeatedLabel, suggestedIn, type Suggestion } from '../../src/suggested.js'
import type { TaskDetails } from '../../src/task.js'
import { Markdown } from '@/components/markdown'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { answerApproval } from '@/lib/api'
import { Link } from '@/lib/router'
import { taskCount } from '@/lib/task-view'

interface SuggestionsFormProps {
  details: TaskDetails
  approval: { visit: string; about: string }
  /** Called once the answer is saved. */
  onAnswered?: () => void
}

/** Whether this approval is about a list to pick from. */
export const asksToPick = ({ history }: TaskDetails, about: string) => suggestedIn(history, about) !== undefined

/** What an agent suggests, for you to tick what is worth doing. */
export function SuggestionsForm({ details: { task, history }, approval, onAnswered }: SuggestionsFormProps) {
  const id = useId()
  const items = suggestedIn(history, approval.about)?.list.items ?? []
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()

  const send = async (answer: 'approve' | 'revise') => {
    if (answer === 'revise' && note.trim() === '') return setProblem('Say in the note what Kiln should look at.')
    setSending(true)
    setProblem(undefined)
    try {
      await answerApproval(task.id, { approval: approval.visit, answer, note: answer === 'revise' ? note : '', ...(answer === 'approve' ? { picked: [...picked] } : {}) })
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-5 text-sm">
      <p>Each one that you tick becomes a task. Kiln doesn't suggest the others again.</p>
      <Repeated history={history} />
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
        {items.map((item, index) => (
          <li key={item.id} className="py-3">
            <Field orientation="horizontal" className="items-start">
              <Checkbox id={`${id}-${index}`} checked={picked.has(item.id)} onCheckedChange={(is) => setPicked((before) => new Set(is === true ? [...before, item.id] : [...before].filter((other) => other !== item.id)))} />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <FieldLabel htmlFor={`${id}-${index}`} className="wrap-anywhere">
                  {item.title}
                </FieldLabel>
                <About item={item} />
              </div>
            </Field>
          </li>
        ))}
      </ul>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>Note</FieldLabel>
          <Textarea id={`${id}-note`} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${id}-note-help`} />
          <FieldDescription id={`${id}-note-help`}>Only for Look again, which makes a new list with your note.</FieldDescription>
        </Field>
      </FieldGroup>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>Your answer wasn't saved</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={() => void send('revise')}>
          Look again
        </Button>
        <Button variant={picked.size === 0 ? 'outline' : 'default'} disabled={sending} onClick={() => void send('approve')}>
          {picked.size === 0 ? 'Turn all down' : `Make ${taskCount(picked.size)}`}
        </Button>
      </div>
    </div>
  )
}

function About({ item: { id, text } }: { item: Suggestion }) {
  return (
    <>
      <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{id}</span>
      <Markdown className="text-sm" text={text} />
    </>
  )
}

/** The runs that show which checks are flaky. */
function Repeated({ history }: Pick<TaskDetails, 'history'>) {
  const ran = history.findLast((entry) => entry.type === 'checks.repeated')
  const mixed = ran?.type === 'checks.repeated' ? repeatedChecks(ran.results).filter(endedDifferently) : []
  if (mixed.length === 0) return null
  return <p>On the same code, {mixed.map(repeatedLabel).join(', and ')}.</p>
}

/** On the task's own page, what became of each one. */
export function SuggestionsCard({ details: { history, taskIds = {} } }: { details: TaskDetails }) {
  const answered = history.findLast((entry) => entry.type === 'approval.answered' && entry.suggested !== undefined)
  if (answered?.type !== 'approval.answered' || !answered.suggested) return null
  const { picked, turnedDown } = answered.suggested
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>What you decided</h2>
        </CardTitle>
        <CardDescription>Kiln doesn't suggest again what you turned down.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3 text-sm">
          {picked.map(({ id, title, key }) => (
            <li key={id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5 wrap-anywhere">
              {taskIds[key] === undefined ? (
                title
              ) : (
                <Link href={`/tasks/${taskIds[key]}`} className="underline underline-offset-4">
                  {title}
                </Link>
              )}
              <Badge variant="live">Became a task</Badge>
            </li>
          ))}
          {turnedDown.map(({ id, title }) => (
            <li key={id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2.5 wrap-anywhere">
              {title}
              <Badge variant="outline">Turned down</Badge>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
