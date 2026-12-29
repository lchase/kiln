import { useState } from 'react'
import { ExternalLinkIcon } from 'lucide-react'
import type { Task, TaskDetails, TaskSummary } from '../../src/task.js'
import { fixPrompt, judgedIn, testedIn, VERDICT_LABELS, type UpdatedPackage, type UpdateVerdict, type Verdict } from '../../src/update.js'
import { CopyButton } from '@/components/copy-button'
import { Markdown } from '@/components/markdown'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { putAside } from '@/lib/api'
import { Link } from '@/lib/router'
import type { Tone } from '@/lib/task-view'

const TONES: Record<Verdict, Tone> = { safe: 'pass', fix: 'changes', hold: 'destructive' }

export const VerdictBadge = ({ verdict }: { verdict: Verdict }) => <Badge variant={TONES[verdict]}>{VERDICT_LABELS[verdict]}</Badge>

/** What an agent made of a dependency update, and what you can do about it. */
export function VerdictDetails({ details: { task, history }, verdict, onAnswered }: { details: TaskDetails; verdict: UpdateVerdict; onAnswered?: () => void }) {
  const { why, packages, places } = verdict
  const attention = packages.filter(({ needsAttention }) => needsAttention)
  return (
    <div className="flex min-w-0 flex-col gap-5 text-sm">
      <Markdown className="text-sm" text={why} />
      {places.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">What to change in your code</h3>
          <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
            {places.map(({ file, line, change }, index) => (
              <li key={index} className="flex flex-col gap-1 py-2.5">
                <code className="font-mono text-xs wrap-anywhere">
                  {file}:{line}
                </code>
                <Markdown className="text-sm" text={change} />
              </li>
            ))}
          </ul>
          <FixPrompt task={task} prompt={fixPrompt(task, verdict, testedIn(history))} />
        </section>
      )}
      <section className="flex flex-col gap-3">
        <h3 className="font-semibold">{packages.length === 1 ? 'The package' : attention.length > 0 && attention.length < packages.length ? `${attention.length} of ${packages.length} packages ${attention.length === 1 ? 'needs' : 'need'} attention` : `${packages.length} packages`}</h3>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
          {[...attention, ...packages.filter(({ needsAttention }) => !needsAttention)].map((each) => (
            <Package key={`${each.name} ${each.from}`} {...each} />
          ))}
        </ul>
      </section>
      {task.state === 'waiting' && <Actions task={task} onAnswered={onAnswered} />}
    </div>
  )
}

function Package({ name, from, to, notes, changes, use, needsAttention }: UpdatedPackage) {
  return (
    <li className="flex min-w-0 flex-col gap-1.5 py-2.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium wrap-anywhere">{name}</span>
        <span className="text-muted-foreground wrap-anywhere">{from === '' ? `new, ${to}` : `${from} to ${to}`}</span>
        {needsAttention && <Badge variant="changes">Needs attention</Badge>}
      </span>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[8rem_1fr]">
        <dt className="text-muted-foreground">Release notes</dt>
        <dd className="min-w-0">{notes === '' ? "Couldn't be found, so nobody knows what they say." : changes === '' ? 'Nothing in them matters here.' : <Markdown className="text-sm" text={changes} />}</dd>
        {notes !== '' && (
          <>
            <dt className="text-muted-foreground">Read in</dt>
            <dd className="wrap-anywhere">{notes}</dd>
          </>
        )}
        {use !== '' && (
          <>
            <dt className="text-muted-foreground">How you use it</dt>
            <dd className="min-w-0">
              <Markdown className="text-sm" text={use} />
            </dd>
          </>
        )}
      </dl>
    </li>
  )
}

function FixPrompt({ task, prompt }: { task: Task; prompt: string }) {
  const [problem, setProblem] = useState<string>()
  const id = `fix-${task.id}`
  return (
    <>
      <Field>
        <FieldLabel htmlFor={id}>A prompt for your own coding agent</FieldLabel>
        <Textarea id={id} readOnly value={prompt} className="max-h-60" aria-describedby={`${id}-help`} />
        <FieldDescription id={`${id}-help`}>Kiln changes nothing here itself. Read the prompt first: an agent wrote parts of it, after reading release notes that anyone can write.</FieldDescription>
      </Field>
      {problem && <DidNotWork problem={problem} />}
      <div className="flex justify-end">
        <CopyButton text={prompt} onProblem={setProblem} />
      </div>
    </>
  )
}

const DidNotWork = ({ problem }: { problem: string }) => (
  <Alert variant="destructive">
    <AlertTitle>That didn't work</AlertTitle>
    <AlertDescription>{problem}</AlertDescription>
  </Alert>
)

function Actions({ task: { id, url }, onAnswered }: { task: Pick<Task, 'id' | 'url'>; onAnswered?: () => void }) {
  const [problem, setProblem] = useState<string>()
  const [isSending, setSending] = useState(false)
  const leave = async () => {
    setSending(true)
    setProblem(undefined)
    try {
      await putAside(id)
      onAnswered?.()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  return (
    <>
      {problem && <DidNotWork problem={problem} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={isSending} onClick={() => void leave()}>
          Put aside
        </Button>
        {url && (
          <Button asChild variant="outline">
            <a href={url} target="_blank" rel="noreferrer">
              <ExternalLinkIcon data-icon="inline-start" aria-hidden /> Open on GitHub
            </a>
          </Button>
        )}
      </div>
    </>
  )
}

const WHAT_NEXT = 'Merge or close it on GitHub, and Kiln notices within about a minute. One that you put aside comes back when it has new commits.'

/** On the task's own page. */
export function VerdictCard({ details }: { details: TaskDetails }) {
  const verdict = judgedIn(details.history)
  if (!verdict) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2>Verdict</h2>
          <VerdictBadge verdict={verdict.verdict} />
        </CardTitle>
        {details.task.state === 'waiting' && <CardDescription>{WHAT_NEXT}</CardDescription>}
      </CardHeader>
      <CardContent>
        <VerdictDetails details={details} verdict={verdict} />
      </CardContent>
    </Card>
  )
}

/** All the updates that need nothing but a merge, as one thing to do. */
export function SafeUpdates({ tasks }: { tasks: TaskSummary[] }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-base leading-snug">{safeLabel(tasks.length)}</CardTitle>
        <CardDescription>Merge or close them on GitHub, and Kiln notices within about a minute. One that you put aside comes back when it has new commits.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {tasks.map((task) => (
            <li key={task.id} className="flex min-w-0 flex-col gap-2 py-4 text-sm first:pt-0 last:pb-0">
              <div className="flex flex-col gap-0.5">
                <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
                  {task.title}
                </Link>
                <span className="text-xs text-muted-foreground">{task.dedupeKey.replace(/^update:/, '')}</span>
              </div>
              <Markdown className="text-sm" text={task.verdict?.why ?? ''} />
              <Actions task={task} />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

export const safeLabel = (count: number) => (count === 1 ? '1 update is safe to merge' : `${count} updates are safe to merge`)
