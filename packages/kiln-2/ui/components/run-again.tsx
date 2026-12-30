import { useId, useState, type FormEvent } from 'react'
import type { PastTask } from '../../src/past-tasks.js'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { runAgain, useNow, useVersions } from '@/lib/api'
import { navigate } from '@/lib/router'
import { whenLabel } from '@/lib/task-view'

/** Has one task of a set done again, on a factory that you pick. */
export function RunAgain({ set, task }: { set: number; task: Pick<PastTask, 'id' | 'title'> }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Run “${task.title}” again`}>
          Run again
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Run again</SheetTitle>
          <SheetDescription className="wrap-anywhere">“{task.title}” goes through the whole workflow, from the code as it was then.</SheetDescription>
        </SheetHeader>
        <PickFactory onPick={async (factory) => navigate(`/reruns/${(await runAgain(set, task.id, factory)).id}`)} />
      </SheetContent>
    </Sheet>
  )
}

type Choice = 'now' | 'version' | 'folder'
const CHOICES: [Choice, string][] = [
  ['now', 'Your factory as it is now'],
  ['version', 'An earlier version of it'],
  ['folder', 'Another folder'],
]

function PickFactory({ onPick }: { onPick: (factory: { folder?: string; version?: string }) => Promise<void> }) {
  const id = useId()
  const now = useNow(60_000)
  const [choice, setChoice] = useState<Choice>('now')
  const [folder, setFolder] = useState('')
  const [version, setVersion] = useState<string>()
  const [isSending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  // Newest first. The one that is used now has a choice of its own.
  const versions = useVersions(0).data?.versions.filter(({ isCurrent }) => !isCurrent).toReversed() ?? []
  const picked = version ?? versions[0]?.version
  const send = async (event: FormEvent) => {
    event.preventDefault()
    setSending(true)
    setProblem(undefined)
    try {
      await onPick(choice === 'folder' ? { folder } : choice === 'version' ? { version: picked } : {})
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }
  return (
    <form onSubmit={(event) => void send(event)} className="flex flex-col gap-5 px-4 pb-6 text-sm">
      <RadioGroup value={choice} onValueChange={(next) => setChoice(next as Choice)} aria-label="On which factory">
        {CHOICES.filter(([value]) => value !== 'version' || versions.length > 0).map(([value, label]) => (
          <Field key={value} orientation="horizontal">
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <FieldLabel htmlFor={`${id}-${value}`}>{label}</FieldLabel>
          </Field>
        ))}
      </RadioGroup>
      {choice === 'version' && (
        <PickFilter label="Version" hasAll={false} options={versions.map((one) => [one.version, `${one.name ?? one.version.slice(0, 7)}${one.since ? `, from ${whenLabel(one.since, now)}` : ''}`])} wanted={picked} onChange={setVersion} />
      )}
      {choice === 'folder' && (
        <Field>
          <FieldLabel htmlFor={`${id}-path`}>Folder</FieldLabel>
          <Input id={`${id}-path`} required autoComplete="off" spellCheck={false} placeholder="~/factories/sonnet-review" value={folder} onChange={(event) => setFolder(event.target.value)} aria-describedby={`${id}-path-help`} />
          <FieldDescription id={`${id}-path-help`}>A copy of your factory folder, with what you want to try changed in it.</FieldDescription>
        </Field>
      )}
      <p className="text-muted-foreground">Nothing of it reaches GitHub or the ticket. Kiln approves what a stage asks approval for, and agents decide their questions themselves. It uses your Claude plan like any other task.</p>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>It didn't start</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap wrap-anywhere">{problem}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={isSending}>
        {isSending ? 'Starting' : 'Run again'}
      </Button>
    </form>
  )
}
