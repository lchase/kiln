import { useId, useState } from 'react'
import { FlaskConicalIcon } from 'lucide-react'
import { whyNotKept, type AddedPastTasks } from '../../src/past-tasks.js'
import type { HistoryEntry, Task } from '../../src/task.js'
import { Loading } from '@/components/loading'
import { NameForm } from '@/components/name-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { addToSet, createSet, takeOutOfSet, useSets } from '@/lib/api'
import { Link } from '@/lib/router'
import { taskCount } from '@/lib/task-view'

/** On the page of a task that has ended: keeps it in one of your sets, or says why that can't be. */
export function AddToSet({ task, history }: { task: Task; history: HistoryEntry[] }) {
  const why = whyNotKept(task, history)
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline">
          <FlaskConicalIcon aria-hidden data-icon="inline-start" />
          Add to a set
        </Button>
      </SheetTrigger>
      <SheetContent className="overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Add to a set</SheetTitle>
          <SheetDescription>Kiln keeps the ticket, your answers, the commit it started from and what you merged, so that the task can be done again to try a factory.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-col gap-6 px-4 pb-6 text-sm">
          {why ? (
            <Alert>
              <AlertTitle>This task can't be in a set</AlertTitle>
              <AlertDescription>{why}.</AlertDescription>
            </Alert>
          ) : (
            <PickSets id={task.id} />
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function PickSets({ id }: { id: number }) {
  const field = useId()
  const { data, error } = useSets()
  /** The set that is being changed. Getting the code can take a while. */
  const [busy, setBusy] = useState<number>()
  const [problem, setProblem] = useState<string>()
  const change = async (set: number, request: () => Promise<AddedPastTasks>) => {
    setBusy(set)
    setProblem(undefined)
    try {
      const { refused } = await request()
      if (refused[0]) setProblem(`${refused[0].why}.`)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setBusy(undefined)
  }
  const createWith = async (name: string) => {
    const { id: set } = (await createSet(name)).sets.at(-1)!
    await change(set, () => addToSet(set, [id]))
  }
  if (!data) return error ? <p className="text-destructive">{error}</p> : <Loading />
  return (
    <>
      {data.sets.length > 0 && (
        <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
          {data.sets.map((set) => (
            <li key={set.id} className="flex items-center justify-between gap-3 py-3">
              <Field orientation="horizontal" className="min-w-0 flex-1">
                <Checkbox
                  id={`${field}-${set.id}`}
                  checked={set.tasks.some((task) => task.id === id)}
                  disabled={busy !== undefined}
                  onCheckedChange={(is) => void change(set.id, () => (is === true ? addToSet(set.id, [id]) : takeOutOfSet(set.id, id)))}
                />
                <FieldLabel htmlFor={`${field}-${set.id}`} className="wrap-anywhere">
                  {set.name}
                </FieldLabel>
              </Field>
              <span className="text-xs text-muted-foreground">
                {busy === set.id ? (
                  'Saving'
                ) : (
                  <Link href={`/sets/${set.id}`} className="underline underline-offset-4">
                    {taskCount(set.tasks.length)}
                  </Link>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <NameForm label={data.sets.length > 0 ? 'Or a new set' : 'Name of your first set'} action="Create and add" placeholder="Such as: small fixes in npkn" onSave={createWith} />
    </>
  )
}
