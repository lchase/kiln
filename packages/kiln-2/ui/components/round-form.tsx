import { useId, useState } from 'react'
import { roundAsked, threadsOf } from '../../src/open-pull-request.js'
import { openRound, type CommentAnswer, type TaskDetails } from '../../src/task.js'
import { Changes } from '@/components/changes'
import { ChecksForApproval } from '@/components/checks'
import { Loading } from '@/components/loading'
import { Said } from '@/components/said'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { answerRound, useChanges } from '@/lib/api'

interface RoundFormProps {
  details: TaskDetails
  /** Called once Kiln has taken it. */
  onAnswered?: () => void
}

/** What a round wants to push and to say to people. Nothing of it is on GitHub yet. */
export function RoundForm({ details, onAnswered }: RoundFormProps) {
  const { task, history } = details
  const id = useId()
  const asked = roundAsked(history)
  const drafts = asked?.type === 'round.asked' ? asked.answers : []
  const started = openRound(history)
  const isChanged = started !== undefined && asked?.type === 'round.asked' && asked.commit !== started.commit
  const [replies, setReplies] = useState<Record<number, string>>(Object.fromEntries(drafts.map(({ comment, reply }) => [comment, reply])))
  const [yours, setYours] = useState<ReadonlySet<number>>(new Set())
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const toPost = drafts.filter(({ comment }) => !yours.has(comment)).map(({ comment }) => ({ comment, reply: replies[comment] ?? '' }))

  const send = async (answer: 'approve' | 'revise') => {
    if (answer === 'revise' && note.trim() === '') return setProblem('Say in the note what should change.')
    if (answer === 'approve' && toPost.some(({ reply }) => reply.trim() === '')) return setProblem('A reply is empty. Write one, or answer that comment yourself.')
    if (!asked) return
    setSending(true)
    setProblem(undefined)
    try {
      await answerRound(task.id, answer === 'approve' ? { asked: asked.position, answer, replies: toPost } : { asked: asked.position, answer, note })
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <div className="flex flex-col gap-5 text-sm">
      <ul className="flex flex-col gap-5">
        {drafts.map((draft) => (
          <Draft
            key={draft.comment}
            draft={draft}
            details={details}
            text={replies[draft.comment] ?? ''}
            onText={(text) => setReplies((before) => ({ ...before, [draft.comment]: text }))}
            isYours={yours.has(draft.comment)}
            onYours={(isYours) => setYours((before) => new Set(isYours ? [...before, draft.comment] : [...before].filter((other) => other !== draft.comment)))}
          />
        ))}
      </ul>
      {isChanged && (
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">What this round changed</h3>
          <RoundChanges taskId={task.id} version={task.position} round={started.round} />
          <ChecksForApproval history={history.filter(({ position }) => position >= started.position)} />
        </section>
      )}
      <Field>
        <FieldLabel htmlFor={id}>Note</FieldLabel>
        <Textarea id={id} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${id}-help`} />
        <FieldDescription id={`${id}-help`}>Only for Send back, which has the round done again with your note.</FieldDescription>
      </Field>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>Your answer wasn't saved</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={sending} onClick={() => void send('revise')}>
          Send back
        </Button>
        <Button disabled={sending} onClick={() => void send('approve')}>
          {[isChanged && 'Push the fix', toPost.length > 0 && (toPost.length === 1 ? 'post 1 reply' : `post ${toPost.length} replies`)].filter(Boolean).join(' and ').replace(/^p/, 'P') || 'Post nothing'}
        </Button>
      </div>
    </div>
  )
}

interface DraftProps {
  draft: CommentAnswer
  details: TaskDetails
  text: string
  onText: (text: string) => void
  /** You answer it yourself, so Kiln posts nothing. */
  isYours: boolean
  onYours: (isYours: boolean) => void
}

function Draft({ draft: { comment, fixed }, details: { history }, text, onText, isYours, onYours }: DraftProps) {
  const id = useId()
  const thread = threadsOf(history).find(({ comments }) => comments.some((said) => said.id === comment))
  // What is about the whole pull request is no thread, so only the one comment belongs here.
  const said = thread?.file === undefined ? thread?.comments.filter((entry) => entry.id === comment) : thread.comments
  return (
    <li className="flex min-w-0 flex-col gap-3 border-t pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant={fixed ? 'pass' : 'outline'}>{fixed ? 'Fixed' : 'Nothing changed'}</Badge>
        {thread?.file ? (
          <code className="font-mono text-xs wrap-anywhere">
            {thread.file}
            {thread.line !== undefined && `:${thread.line}`}
          </code>
        ) : (
          <span>On the pull request as a whole</span>
        )}
        {said?.[0] && (
          <a href={said[0].url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            Open on GitHub
          </a>
        )}
      </div>
      {said && <Said comments={said} />}
      <FieldGroup className="gap-3">
        <Field data-disabled={isYours}>
          <FieldLabel htmlFor={`${id}-reply`}>Reply</FieldLabel>
          <Textarea id={`${id}-reply`} value={text} disabled={isYours} onChange={(event) => onText(event.target.value)} aria-describedby={`${id}-help`} />
          <FieldDescription id={`${id}-help`}>
            {isYours ? 'Kiln posts nothing here, and the comment stays with you.' : `Kiln posts it as you${fixed ? ', puts “Fixed in” and the commit in front,' : ''} and says below it that it comes from Kiln.`}
          </FieldDescription>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id={`${id}-yours`} checked={isYours} onCheckedChange={(checked) => onYours(checked === true)} />
          <FieldLabel htmlFor={`${id}-yours`} className="font-normal">
            I answer this one myself
          </FieldLabel>
        </Field>
      </FieldGroup>
    </li>
  )
}

function RoundChanges({ taskId, version, round }: { taskId: number; version: number; round: number }) {
  const { data, error } = useChanges(taskId, version, round)
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>The changes couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }
  return data ? <Changes taskId={taskId} version={version} changes={data} findings={[]} round={round} /> : <Loading />
}
