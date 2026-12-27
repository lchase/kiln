import { useState } from 'react'
import { pullRequestChecks, type TaskDetails } from '../../src/task.js'
import { threadsOf } from '../../src/open-pull-request.js'
import { CancelButton } from '@/components/cancel-button'
import { RoundList } from '@/components/rounds'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { answerReady } from '@/lib/api'
import { pullRequestChecksLabel, pullRequestLabel, roundsOf, threadsLabel } from '@/lib/task-view'

interface ReadyFormProps {
  details: TaskDetails
  /** Whether the page shows the rounds elsewhere. */
  hideRounds?: boolean
  /** Whether the page has no other way to end the task. */
  canEnd?: boolean
  /** Called once Kiln has taken it. */
  onAnswered?: () => void
}

/** Asks whether a draft is ready for people to review, with what Kiln did on it so far. */
export function ReadyForm({ details, hideRounds, canEnd, onAnswered }: ReadyFormProps) {
  const { task, history } = details
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const rounds = roundsOf(details)
  const answers = rounds.flatMap((round) => round.answers)
  const fixed = answers.filter((answer) => answer.fixed).length
  const facts = [
    ["GitHub's checks", pullRequestChecksLabel(pullRequestChecks(history))],
    ['Rounds', rounds.length === 0 ? 'None were needed.' : String(rounds.length)],
    ['Comments', answers.length === 0 ? threadsLabel(threadsOf(history)) : `Kiln fixed ${fixed} and declined ${answers.length - fixed}.`],
  ]

  const send = async (ready: boolean) => {
    setSending(true)
    setProblem(undefined)
    try {
      await answerReady(task.id, ready)
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <div className="flex flex-col gap-4 text-sm">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 wrap-anywhere">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {!hideRounds && rounds.length > 0 && <RoundList details={details} />}
      <p className="text-muted-foreground">
        Once it is ready, GitHub asks people to review it. If you say no, it stays a draft, and Kiln asks again after the next commit.{' '}
        <a href={task.pullRequest} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
          {task.pullRequest && pullRequestLabel(task.pullRequest)}
        </a>
      </p>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>Your answer wasn't saved</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {canEnd && <CancelButton id={task.id} label="End task" isInReview onCancelled={onAnswered} />}
        <Button variant="outline" disabled={sending} onClick={() => void send(false)}>
          Not yet
        </Button>
        <Button disabled={sending} onClick={() => void send(true)}>
          Mark as ready
        </Button>
      </div>
    </div>
  )
}
