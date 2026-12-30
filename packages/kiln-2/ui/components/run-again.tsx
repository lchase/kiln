import { useState, type FormEvent } from 'react'
import type { PastTask } from '../../src/past-tasks.js'
import { FactoryFields } from '@/components/factory-fields'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { runAgain, type PickedFactory } from '@/lib/api'
import { navigate } from '@/lib/router'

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

function PickFactory({ onPick }: { onPick: (factory: PickedFactory) => Promise<void> }) {
  const [picked, setPicked] = useState<PickedFactory>({})
  const [isSending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const send = async (event: FormEvent) => {
    event.preventDefault()
    setSending(true)
    setProblem(undefined)
    try {
      await onPick(picked)
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }
  return (
    <form onSubmit={(event) => void send(event)} className="flex flex-col gap-5 px-4 pb-6 text-sm">
      <FactoryFields label="On which factory" picked={picked} onPick={setPicked} />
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
