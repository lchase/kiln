import { useId, useState } from 'react'
import { verdictOf } from '../../src/compare.js'
import type { ImprovementDetails } from '../../src/improvements.js'
import { TASKS_FOR_PATTERN, type ShownProblem } from '../../src/problems.js'
import { FileChanges } from '@/components/changes'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { diffOfImprovement, editImprovement, makeTicket, suggestImprovement, useComparisons } from '@/lib/api'
import { progressLabel, STATUS, testLabel } from '@/lib/comparisons-view'
import { aboutImprovement } from '@/lib/problems-view'
import { Link } from '@/lib/router'
import { stageLabel } from '@/lib/setbacks-view'
import { useAct } from '@/lib/use-act'

/** What an agent would change in your factory against a problem, or a button to ask one. */
export function ImprovementSection({ problem, details, now }: { problem: ShownProblem; details?: ImprovementDetails; now: Date }) {
  const { isBusy, problem: refused, act } = useAct()
  const canAsk = !problem.isNone && problem.tasks.length >= TASKS_FOR_PATTERN
  if (!details && !canAsk) return null
  const isWriting = details?.improvement.state === 'writing'
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-base font-semibold">What could help</h2>
          <p className="max-w-[80ch] text-sm text-muted-foreground">
            {details ? aboutImprovement(details.improvement, now) : 'An agent can read these examples and your factory, and suggest a change to its prompts, instructions, skills or models. Your factory stays as it is.'}
          </p>
        </div>
        {canAsk && !isWriting && (
          <Button size="sm" variant={details ? 'outline' : 'default'} disabled={isBusy} onClick={() => void act(() => suggestImprovement(problem.id))}>
            {details ? 'Suggest something else' : 'Suggest a change'}
          </Button>
        )}
      </div>
      {refused && <p role="alert" className="text-sm text-destructive">{refused}</p>}
      {details && <Answer key={details.improvement.id} details={details} />}
    </section>
  )
}

function Answer({ details: { improvement, change, isOutdated, waitsFor } }: { details: ImprovementDetails }) {
  const { state, why, refused, ticket } = improvement
  if (state === 'writing') {
    return (
      <Alert variant={waitsFor ? 'changes' : 'default'}>
        <AlertTitle>{waitsFor ? 'The suggestion waits' : 'An agent is writing a suggestion'}</AlertTitle>
        <AlertDescription className="whitespace-pre-line wrap-anywhere">
          {waitsFor ? `${waitsFor}. It goes on by itself.` : 'It works on a copy of your factory. You can leave this page.'}
          {refused && `\nKiln didn't take the last try:\n${refused}`}
        </AlertDescription>
      </Alert>
    )
  }
  if (state === 'failed') {
    return (
      <Alert variant="destructive">
        <AlertTitle>There is no suggestion that Kiln could take</AlertTitle>
        <AlertDescription className="whitespace-pre-line wrap-anywhere">{refused}</AlertDescription>
      </Alert>
    )
  }
  return (
    <>
      {why && <p className="max-w-[70ch] text-[15px] leading-6 whitespace-pre-line wrap-anywhere">{why}</p>}
      {state === 'ready' && !change && <p className="text-sm text-muted-foreground">Kiln has no copy of this suggestion any more.</p>}
      {change && (
        <>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {change.changes.map(({ text }) => (
              <li key={text} className="wrap-anywhere">{text}</li>
            ))}
          </ul>
          {change.changesFinder && (
            <Alert variant="changes">
              <AlertTitle>It changes the stage that finds this problem</AlertTitle>
              <AlertDescription>When {change.changesFinder.map(stageLabel).join(' and ')} looks less closely, the problem shows less often without being solved. Read the changed lines with that in mind.</AlertDescription>
            </Alert>
          )}
          {isOutdated && (
            <Alert>
              <AlertTitle>Your factory has changed since</AlertTitle>
              <AlertDescription>The changed lines are compared with your factory as it was when the agent started.</AlertDescription>
            </Alert>
          )}
          <FileChanges files={change.files} version={0} diffOf={(file) => diffOfImprovement(improvement.id, file, improvement.version!)} rest="Edit the text to see all of it." />
          <Tests problem={improvement.problem} improvement={improvement.id} version={improvement.version!} />
          <EditText key={improvement.version} id={improvement.id} texts={change.texts} />
        </>
      )}
      {ticket && <Ticket id={improvement.id} ticket={ticket} />}
    </>
  )
}

/** The tests of a suggestion, newest first, and the way to another one. */
function Tests({ problem, improvement, version }: { problem: number; improvement: number; version: string }) {
  const { data } = useComparisons()
  const tests = data?.comparisons.filter(({ test }) => test?.improvement === improvement) ?? []
  const isTested = tests.some(({ setups }) => setups[1].version === version)
  return (
    <div className="flex flex-col items-start gap-3">
      {tests.length > 0 && (
        <ul className="flex w-full flex-col divide-y rounded-md bg-muted/50 text-sm">
          {tests.map((one) => (
            <li key={one.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-4">
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                <Link href={`/comparisons/${one.id}`} className="font-semibold hover:underline">
                  Test on {one.tasks.length === 1 ? '1 past task' : `${one.tasks.length} past tasks`}
                </Link>
                <span className="text-muted-foreground">
                  {one.setups[1].version !== version && 'With an earlier text of the change. '}
                  {testLabel(verdictOf(one), one.status === 'done')}
                </span>
              </div>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-xs text-muted-foreground">{progressLabel(one)}</span>
                <Badge variant={STATUS[one.status].tone}>{STATUS[one.status].label}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Button asChild variant={isTested ? 'outline' : 'default'} size="sm">
        <Link href={`/results/problems/${problem}/test/${improvement}`}>{isTested ? 'Test it again' : 'Test it on past tasks'}</Link>
      </Button>
    </div>
  )
}

function EditText({ id, texts }: { id: number; texts: Record<string, string> }) {
  const field = useId()
  const [file, setFile] = useState<string>()
  const [text, setText] = useState('')
  const { isBusy, problem, act } = useAct()
  const open = (name: string) => {
    setFile(name)
    setText(texts[name]!)
  }
  if (file === undefined) {
    return (
      <div className="flex flex-wrap gap-2">
        {Object.keys(texts).map((name) => (
          <Button key={name} variant="outline" size="sm" onClick={() => open(name)}>
            {Object.keys(texts).length === 1 ? 'Edit the text' : `Edit ${name}`}
          </Button>
        ))}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      <Field data-invalid={problem !== undefined || undefined}>
        <FieldLabel htmlFor={field} className="font-mono text-xs wrap-anywhere">{file}</FieldLabel>
        <Textarea id={field} value={text} rows={16} spellCheck={false} aria-invalid={problem !== undefined || undefined} onChange={(event) => setText(event.target.value)} className="max-h-[70vh] font-mono text-xs" />
        {problem && <p role="alert" className="text-sm whitespace-pre-line wrap-anywhere text-destructive">{problem}</p>}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={isBusy || text === texts[file] || text.trim() === ''} onClick={() => void act(() => editImprovement(id, file, text))}>
          Save the text
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setFile(undefined)}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function Ticket({ id, ticket: { repo, title: suggested, text: written, task } }: { id: number; ticket: NonNullable<ImprovementDetails['improvement']['ticket']> }) {
  const field = useId()
  const [title, setTitle] = useState(suggested)
  const [text, setText] = useState(written)
  const { isBusy, problem, act } = useAct()
  if (task !== undefined) {
    return (
      <p className="text-sm">
        You made it a task:{' '}
        <Link href={`/tasks/${task}`} className="underline underline-offset-4">
          {suggested}
        </Link>
      </p>
    )
  }
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <p className="text-sm">The cause is in {repo}, so another factory wouldn't help much. Kiln can put it right there, as a task with a pull request like any other.</p>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${field}-title`}>Title</FieldLabel>
          <Input id={`${field}-title`} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${field}-text`}>What to do</FieldLabel>
          <Textarea id={`${field}-text`} value={text} rows={8} onChange={(event) => setText(event.target.value)} />
        </Field>
      </FieldGroup>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <Button className="self-start" disabled={isBusy || title.trim() === ''} onClick={() => void act(() => makeTicket(id, { title: title.trim(), text }))}>
        Make it a task
      </Button>
    </div>
  )
}
