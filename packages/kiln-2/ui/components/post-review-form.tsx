import { useId, useMemo, useState } from 'react'
import { draftOf, earlierReview, postFor, type Verdict } from '../../src/posted-review.js'
import type { EarlierComment, ReviewComment, TaskDetails } from '../../src/task.js'
import { Markdown } from '@/components/markdown'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { answerReview, useShown, useChanges, useDiff, usePullNews } from '@/lib/api'
import { around, linesOf } from '@/lib/diff-view'
import { commentsLabel, pullNewsLabel } from '@/lib/task-view'
import { cn } from '@/lib/utils'

interface PostReviewFormProps {
  details: TaskDetails
  approval: { visit: string; about: string }
  /** Called once Kiln has taken it. */
  onAnswered?: () => void
}

/** Whether this approval is about a review to post. */
export const asksToPost = ({ task, stages }: TaskDetails, approval: string) => task.pull !== undefined && postFor(stages, approval) !== undefined

/** A review of somebody else's pull request, to change before it goes out. Nothing of it is on GitHub yet. */
export function PostReviewForm({ details, approval, onAnswered }: PostReviewFormProps) {
  const { task, history, stages } = details
  const id = useId()
  const [draft] = useState(() => draftOf(history, approval.about, postFor(stages, approval.visit)!))
  const [texts, setTexts] = useState(draft.comments.map(({ text }) => text))
  const [dropped, setDropped] = useState<ReadonlySet<number>>(new Set())
  const [opening, setOpening] = useState(draft.opening)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState<'post' | 'nothing' | 'again'>()
  const [problem, setProblem] = useState<string>()
  const earlier = earlierReview(history)
  const { data } = usePullNews(task.id)
  const news = data?.news
  const changes = useChanges(task.id, task.position).data
  const kept = texts.flatMap((text, index) => (dropped.has(index) ? [] : [{ index, text }]))
  const isEmpty = kept.length === 0 && opening.trim() === ''

  const send = async (answer: 'post' | 'nothing' | 'again') => {
    if (answer !== 'nothing' && kept.some(({ text }) => text.trim() === '')) return setProblem('A comment is empty. Write something, or untick it.')
    if (answer === 'again' && note.trim() === '' && !news && dropped.size === 0) return setProblem('Say in the note what Kiln should look at.')
    setSending(answer)
    setProblem(undefined)
    try {
      await answerReview(task.id, answer === 'nothing' ? { approval: approval.visit, answer } : { approval: approval.visit, answer, opening, comments: kept, note, seen: news?.commit })
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
      setSending(undefined)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-5 text-sm">
      {draft.summary && (
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="font-semibold">What this pull request does</h3>
          <Markdown text={draft.summary} />
          {changes && (
            <p className="text-muted-foreground">
              {changes.files.length} {changes.files.length === 1 ? 'file' : 'files'} changed, <span className="text-pass">+{changes.files.reduce((sum, { added }) => sum + added, 0)}</span>{' '}
              <span className="text-destructive">−{changes.files.reduce((sum, { removed }) => sum + removed, 0)}</span>
            </p>
          )}
        </section>
      )}
      {earlier && earlier.comments.length > 0 && (
        <section className="flex min-w-0 flex-col gap-3">
          <h3 className="font-semibold">Your earlier comments</h3>
          <ul className="flex flex-col gap-3">
            {earlier.comments.map((comment) => (
              <Earlier key={comment.id} comment={comment} verdict={draft.earlier.find((entry) => entry.comment === comment.id)} />
            ))}
          </ul>
        </section>
      )}
      <section className="flex min-w-0 flex-col gap-3">
        <h3 className="font-semibold">{earlier?.commit ? 'New comments' : 'Comments'}</h3>
        {draft.comments.length === 0 && <p>Kiln found nothing {earlier?.commit ? 'new ' : ''}to comment on.</p>}
        {draft.comments.length > 0 && (
          <ul className="flex flex-col gap-5">
            {draft.comments.map((comment, index) => (
              <Comment
                key={index}
                taskId={task.id}
                version={task.position}
                comment={comment}
                text={texts[index] ?? ''}
                onText={(text) => setTexts((before) => before.map((other, at) => (at === index ? text : other)))}
                isKept={!dropped.has(index)}
                onKept={(isKept) => setDropped((before) => new Set(isKept ? [...before].filter((other) => other !== index) : [...before, index]))}
              />
            ))}
          </ul>
        )}
      </section>
      <FieldGroup className="gap-4 border-t pt-4">
        <Field>
          <FieldLabel htmlFor={`${id}-opening`}>How the review begins</FieldLabel>
          <Textarea id={`${id}-opening`} value={opening} onChange={(event) => setOpening(event.target.value)} aria-describedby={`${id}-opening-help`} />
          <FieldDescription id={`${id}-opening-help`}>Kiln posts it all as you, and says below this that the review comes from Kiln. It never approves or asks for changes.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>Note</FieldLabel>
          <Textarea id={`${id}-note`} value={note} onChange={(event) => setNote(event.target.value)} aria-describedby={`${id}-note-help`} />
          <FieldDescription id={`${id}-note-help`}>Only for Look again, which has Kiln review the newest code with your note. It is told what you dropped and rewrote.</FieldDescription>
        </Field>
      </FieldGroup>
      {news && (
        <Alert variant="changes">
          <AlertTitle>{pullNewsLabel(news).title}</AlertTitle>
          <AlertDescription>{pullNewsLabel(news).text}</AlertDescription>
        </Alert>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={sending !== undefined} onClick={() => void send('again')}>
          Look again
        </Button>
        <Button variant={isEmpty ? 'default' : 'outline'} disabled={sending !== undefined} onClick={() => void send('nothing')}>
          Post nothing
        </Button>
        {!isEmpty && (
          <Button disabled={sending !== undefined || news?.ended !== undefined} onClick={() => void send('post')}>
            {sending === 'post' ? 'Posting…' : `Post ${kept.length === 0 ? 'without comments' : commentsLabel(kept.length)} as you`}
          </Button>
        )}
      </div>
    </div>
  )
}

/** One that is on GitHub already, and what came of it. */
function Earlier({ comment: { file, line, text, url, isResolved }, verdict }: { comment: EarlierComment; verdict?: Verdict }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/50 p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {verdict && <Badge variant={verdict.fixed ? 'pass' : 'changes'}>{verdict.fixed ? 'Dealt with' : 'Still open'}</Badge>}
        <a href={url} target="_blank" rel="noreferrer" className="font-mono text-xs wrap-anywhere underline underline-offset-4">
          {file}
          {line !== undefined && `:${line}`}
        </a>
        {isResolved && <span className="text-xs text-muted-foreground">resolved on GitHub</span>}
      </div>
      <Markdown text={text} />
      {verdict && (
        <div className="text-muted-foreground">
          <Markdown text={verdict.why} />
        </div>
      )}
    </li>
  )
}

interface CommentProps {
  taskId: number
  version: number
  comment: ReviewComment
  text: string
  onText: (text: string) => void
  isKept: boolean
  onKept: (isKept: boolean) => void
}

function Comment({ taskId, version, comment: { file, line, kind }, text, onText, isKept, onKept }: CommentProps) {
  const id = useId()
  return (
    <li className="flex min-w-0 flex-col gap-3 border-t pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {kind && <Badge variant="outline">{kind}</Badge>}
        <code className="font-mono text-xs wrap-anywhere">
          {file}:{line}
        </code>
        <Field orientation="horizontal" className="ml-auto w-auto">
          <Checkbox id={`${id}-keep`} checked={isKept} onCheckedChange={(checked) => onKept(checked === true)} />
          <FieldLabel htmlFor={`${id}-keep`} className="font-normal">
            Post this
          </FieldLabel>
        </Field>
      </div>
      <Code taskId={taskId} version={version} file={file} line={line} />
      <Field data-disabled={!isKept}>
        <FieldLabel htmlFor={`${id}-text`} className="sr-only">
          Comment on {file}, line {line}
        </FieldLabel>
        <Textarea id={`${id}-text`} value={text} disabled={!isKept} onChange={(event) => onText(event.target.value)} />
      </Field>
    </li>
  )
}

/** The line that the comment is about, with a few of the diff around it. */
function Code({ taskId, version, file, line }: { taskId: number; version: number; file: string; line: number }) {
  const { data, error } = useDiff(useShown().diffOf(taskId, file), version)
  const lines = useMemo(() => around(linesOf(data?.text ?? ''), line), [data, line])
  if (error) return <p className="text-destructive">The code couldn't be loaded. {error}</p>
  if (!data) return <Skeleton className="h-16 w-full" />
  if (lines.length === 0) return <p className="text-muted-foreground">This part of the change is too long to show here.</p>
  return (
    <div className="overflow-x-auto rounded-md bg-muted/50 py-2" tabIndex={0} role="region" aria-label={`${file}, line ${line}`}>
      <div className="w-max min-w-full font-mono text-xs leading-5">
        {lines.map(({ kind, text, line: number }, index) => (
          <div key={index} className={cn('flex border-l-2 border-transparent', kind === 'added' && 'bg-pass/10', kind === 'removed' && 'bg-destructive/10', number === line && 'border-human')}>
            <span aria-hidden className="w-12 shrink-0 pr-3 text-right text-muted-foreground select-none">
              {number}
            </span>
            <span className="pr-3 whitespace-pre">{text || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
