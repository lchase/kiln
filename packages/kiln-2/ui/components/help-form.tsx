import { useId, useState } from 'react'
import { isDecision, MAX_ADDED_ROUNDS, type TaskDetails } from '../../src/task.js'
import { CancelButton } from '@/components/cancel-button'
import { Reason } from '@/components/reason'
import { RoundList } from '@/components/rounds'
import { StageOutput } from '@/components/stage-output'
import { TakeOverButton } from '@/components/take-over-button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { retryTask } from '@/lib/api'
import { roundsLabel, triesOf, visitLabel } from '@/lib/task-view'

interface HelpFormProps {
  details: TaskDetails
  /** For a page that shows the stages and rounds anyway. */
  hideTries?: boolean
  /** Called once Kiln has taken it. */
  onHelped?: () => void
}

/** What was tried on a stuck or failed task, and what you can do about it. */
export function HelpForm({ details, hideTries = false, onHelped }: HelpFormProps) {
  const { task, history, help } = details
  const id = useId()
  const [note, setNote] = useState('')
  const [rounds, setRounds] = useState('1')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  if (!help) return null

  const send = async (more?: number) => {
    setSending(true)
    setProblem(undefined)
    try {
      await retryTask(task.id, { position: task.position, note, rounds: more })
      onHelped?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  const stage = help.visit && visitLabel(help.visit.replace(/#\d+$/, ''))
  const count = Number(rounds)
  const isCount = Number.isInteger(count) && count >= 1 && count <= MAX_ADDED_ROUNDS
  // The page says above what went wrong last.
  const tries = (help.visit && !isDecision(help.visit) ? triesOf(history, help.visit) : []).filter((attempt) => !('failure' in attempt && attempt.failure === task.reason))

  return (
    <div className="flex flex-col gap-5">
      {!hideTries && history.some(({ type }) => type === 'round.started') && (
        <section className="flex flex-col gap-3">
          <h3 className="text-base font-semibold">Rounds so far</h3>
          <RoundList details={details} />
        </section>
      )}
      {!hideTries && tries.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="text-base font-semibold">What was tried</h3>
          {tries.map((attempt) =>
            'failure' in attempt ? (
              <div key={attempt.visit} className="text-sm wrap-anywhere">
                <span className="text-muted-foreground">{visitLabel(attempt.visit)} failed:</span> <Reason text={attempt.failure} />
              </div>
            ) : (
              attempt.outputs.map((output) => <StageOutput key={`${output.visit}/${output.name}`} {...output} />)
            ),
          )}
        </section>
      )}
      <FieldGroup className="gap-4">
        {(help.canRetry || help.canAddRounds) && help.hasNextAgent && (
          <Field>
            <FieldLabel htmlFor={id}>Note</FieldLabel>
            <Textarea id={id} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${id}-help`} />
            <FieldDescription id={`${id}-help`}>{help.startsRound ? 'Say what an agent should do about it. You can leave it empty.' : 'The next agent reads it. You can leave it empty.'}</FieldDescription>
          </Field>
        )}
        {help.canAddRounds && (
          <Field data-invalid={!isCount}>
            <FieldLabel htmlFor={`${id}-rounds`}>More rounds</FieldLabel>
            <Input
              id={`${id}-rounds`}
              type="number"
              min={1}
              max={MAX_ADDED_ROUNDS}
              value={rounds}
              aria-invalid={!isCount}
              aria-describedby={`${id}-rounds-help`}
              onChange={(event) => setRounds(event.target.value)}
            />
            <FieldDescription id={`${id}-rounds-help`}>
              1 to {MAX_ADDED_ROUNDS}. {help.startsRound ? 'One starts now, and the others follow as long as checks fail. The task stops here again after that.' : 'The work goes back once more for each, and the task stops here again after that.'}
            </FieldDescription>
          </Field>
        )}
        {problem && (
          <Alert variant="destructive">
            <AlertTitle>Nothing was started</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <CancelButton id={task.id} label="End task" isInReview={task.pullRequest !== undefined} onCancelled={onHelped} />
          {task.pullRequest && <TakeOverButton id={task.id} onDone={onHelped} />}
          {help.canRetry && (
            <Button variant={help.canAddRounds ? 'outline' : 'default'} disabled={sending} onClick={() => void send()}>
              {help.startsAnyway ? 'Start it anyway' : help.startsRound ? 'Start a round' : help.visit && isDecision(help.visit) ? 'Have it decide again' : stage ? `Run ${stage} again` : help.hasNextAgent || task.pull ? 'Try again' : 'Try the pull request again'}
            </Button>
          )}
          {help.canAddRounds && (
            <Button disabled={sending || !isCount} onClick={() => void send(count)}>
              Allow {isCount ? roundsLabel(count) : 'more rounds'}
            </Button>
          )}
        </div>
      </FieldGroup>
    </div>
  )
}
