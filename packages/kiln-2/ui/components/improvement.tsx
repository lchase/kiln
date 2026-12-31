import { useId, useState } from 'react'
import { outcomeOf, verdictOf } from '../../src/compare.js'
import type { TakenChange } from '../../src/effect.js'
import type { Decision, ImprovementDetails } from '../../src/improvements.js'
import { TASKS_FOR_PATTERN, type ShownProblem } from '../../src/problems.js'
import { FileChanges } from '@/components/changes'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { declineImprovement, diffOfImprovement, editImprovement, makeTicket, suggestImprovement, takeOutImprovement, takeOverImprovement, useComparisons } from '@/lib/api'
import { progressLabel, STATUS, testLabel, testNumbers } from '@/lib/comparisons-view'
import { aboutImprovement, effectLabel, ungroupedLabel } from '@/lib/problems-view'
import { Link } from '@/lib/router'
import { stageLabel } from '@/lib/setbacks-view'
import { whenLabel } from '@/lib/task-view'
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
      {details && <Answer key={details.improvement.id} details={details} now={now} />}
    </section>
  )
}

/** The suggestion itself, with all that you can do about it. */
export function Answer({ details, now }: { details: ImprovementDetails; now: Date }) {
  const { improvement, change, isOutdated, misfit, isIn, waitsFor } = details
  const { state, why, refused, ticket, decision } = improvement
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
            <Alert variant={misfit !== undefined ? 'changes' : 'default'}>
              <AlertTitle>Your factory has changed since</AlertTitle>
              <AlertDescription className="whitespace-pre-line wrap-anywhere">
                {isIn
                  ? 'It has this change already.'
                  : misfit !== undefined
                    ? `Kiln can't put this change in it by itself. ${misfit}\nThe lines below are compared with your factory as it was when the agent started.`
                    : 'Kiln fitted the change into it. The lines below are what would change in it now. Tests ran on your factory as it was before.'}
              </AlertDescription>
            </Alert>
          )}
          <FileChanges files={change.files} version={0} diffOf={(file) => diffOfImprovement(improvement.id, change, file)} rest={decision ? 'Your factory folder has all of it.' : 'Edit the text to see all of it.'} />
          <Tests problem={improvement.problem} improvement={improvement.id} version={improvement.version!} isDecided={decision !== undefined} />
          {!decision && <EditText key={improvement.version} id={improvement.id} texts={change.texts} />}
        </>
      )}
      {ticket && (!decision || ticket.task !== undefined) && <Ticket id={improvement.id} ticket={ticket} />}
      {decision?.what === 'declined' ? <Declined decision={decision} now={now} /> : details.taken ? <Took details={details} taken={details.taken} now={now} /> : (state === 'ready' || (ticket && ticket.task === undefined)) && <Decide details={details} />}
    </>
  )
}

/** The tests of a suggestion, newest first, and the way to another one. */
function Tests({ problem, improvement, version, isDecided }: { problem: number; improvement: number; version: string; isDecided: boolean }) {
  const { data } = useComparisons()
  const tests = data?.comparisons.filter(({ test }) => test?.improvement === improvement) ?? []
  if (isDecided && tests.length === 0) return null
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
                {testNumbers(verdictOf(one)) && <span className="text-xs text-muted-foreground">{testNumbers(verdictOf(one))}</span>}
              </div>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-xs text-muted-foreground">{progressLabel(one)}</span>
                <Badge variant={STATUS[one.status].tone}>{STATUS[one.status].label}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!isDecided && (
        <Button asChild variant={isTested ? 'outline' : 'default'} size="sm">
          <Link href={`/results/problems/${problem}/test/${improvement}`}>{isTested ? 'Test it again' : 'Test it on past tasks'}</Link>
        </Button>
      )}
    </div>
  )
}

/** Takes it over, or turns it down for a reason. Neither has to wait for a test. */
function Decide({ details: { improvement: { id, version }, change, misfit, isIn } }: { details: ImprovementDetails }) {
  const field = useId()
  const { data } = useComparisons()
  const { isBusy, problem, act } = useAct()
  const [isDeclining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const tests = data?.comparisons.filter(({ test, setups }) => test?.improvement === id && setups[1].version === version) ?? []
  const helps = tests.some((one) => one.status === 'done' && outcomeOf(verdictOf(one)) === 'helps')
  return (
    <div className="flex max-w-3xl flex-col items-start gap-3 border-t pt-4">
      {!isDeclining && change && misfit === undefined && !isIn && (
        <p className="text-sm">
          Taking it over puts these lines in your factory folder, and new tasks start on them.
          {data && !helps && (tests.length === 0 ? " It wasn't tested, so nobody knows whether it helps." : " No test showed that it helps. You can take it over all the same.")}
        </p>
      )}
      {problem && <p role="alert" className="text-sm whitespace-pre-line wrap-anywhere text-destructive">{problem}</p>}
      {isDeclining ? (
        <form
          className="flex w-full flex-col items-start gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            void act(() => declineImprovement(id, reason))
          }}
        >
          <Field>
            <FieldLabel htmlFor={field}>Why not?</FieldLabel>
            <Textarea id={field} value={reason} rows={3} maxLength={5000} autoFocus onChange={(event) => setReason(event.target.value)} />
            <FieldDescription>Agents that suggest something later read this. The same change isn't suggested again.</FieldDescription>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={isBusy || reason.trim() === ''}>
              Turn it down
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {change && misfit === undefined && !isIn && (
            <Button size="sm" variant={helps ? 'default' : 'outline'} disabled={isBusy} onClick={() => void act(() => takeOverImprovement(id, { from: change.from, to: change.to }))}>
              Take it over
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={isBusy} onClick={() => setDeclining(true)}>
            Turn it down
          </Button>
        </div>
      )}
    </div>
  )
}

function Declined({ decision: { at, reason }, now }: { decision: Extract<Decision, { what: 'declined' }>; now: Date }) {
  return (
    <Alert>
      <AlertTitle>You turned it down, {whenLabel(at, now)}</AlertTitle>
      <AlertDescription className="whitespace-pre-line wrap-anywhere">{reason}</AlertDescription>
    </Alert>
  )
}

/** One that you took over: whether it helped in your own tasks, and the way back. */
function Took({ details: { improvement: { id }, undo }, taken, now }: { details: ImprovementDetails; taken: TakenChange; now: Date }) {
  const { isBusy, problem, act } = useAct()
  const [isLeaving, setLeaving] = useState(false)
  const { at, after, out } = taken.taken
  const ungrouped = ungroupedLabel(taken)
  return (
    <div className="flex max-w-3xl flex-col items-start gap-3 border-t pt-4 text-sm">
      <h3 className="font-semibold">
        You took it over, {whenLabel(at, now)}
        {out && `, and out again, ${whenLabel(out.at, now)}`}
      </h3>
      <p>{effectLabel(taken)}</p>
      {ungrouped && <p className="text-muted-foreground">{ungrouped}</p>}
      {!out && <p className="text-muted-foreground">New tasks start on it since version {after.slice(0, 7)} of your factory. If you keep your factory folder in git, commit it there.</p>}
      {problem && <p role="alert" className="whitespace-pre-line wrap-anywhere text-destructive">{problem}</p>}
      {undo && !isLeaving && (
        <Button size="sm" variant="outline" onClick={() => setLeaving(true)}>
          Take it out again
        </Button>
      )}
      {undo && isLeaving && ('misfit' in undo ? (
        <Alert variant="changes">
          <AlertTitle>Kiln can't take it out by itself</AlertTitle>
          <AlertDescription className="whitespace-pre-line wrap-anywhere">{undo.misfit}</AlertDescription>
        </Alert>
      ) : (
        <div className="flex w-full min-w-0 flex-col gap-3">
          <p>This changes in your factory folder. What you changed there since stays.</p>
          <FileChanges files={undo.files} diffOf={(file) => diffOfImprovement(id, undo, file)} version={0} rest="Your factory folder has all of it." />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={isBusy} onClick={() => void act(() => takeOutImprovement(id, { from: undo.from, to: undo.to }))}>
              Take it out
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setLeaving(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ))}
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
