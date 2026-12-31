import { useId, useState, type MouseEvent } from 'react'
import { PencilIcon, PlusIcon, ScaleIcon } from 'lucide-react'
import type { AddedPastTasks, PastTaskSetNow } from '../../src/past-tasks.js'
import type { FinishedTask } from '../../src/results.js'
import { Fold } from '@/components/fold'
import { ComparisonList } from '@/components/comparison-list'
import { RerunList } from '@/components/rerun-list'
import { RunAgain } from '@/components/run-again'
import { Loading } from '@/components/loading'
import { Markdown } from '@/components/markdown'
import { BackLink, PageHeader } from '@/components/page-header'
import { NameForm } from '@/components/name-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { addToSet, createSet, removeSet, renameSet, takeOutOfSet, useFinished, useComparisons, useNow, useReruns, useSets } from '@/lib/api'
import { Link, navigate } from '@/lib/router'
import { pullRequestLabel, taskCount, undoneLabel, visitLabel, whenLabel } from '@/lib/task-view'

type Kept = PastTaskSetNow['tasks'][number]

const Failed = ({ error }: { error: string }) => (
  <Alert variant="destructive">
    <AlertTitle>The sets couldn't be loaded</AlertTitle>
    <AlertDescription>{error}</AlertDescription>
  </Alert>
)

export function SetsPage() {
  const { data, error } = useSets()
  return (
    <>
      <PageHeader title="Task sets">Finished tasks that you keep, to do them again when you want to try something in your factory.</PageHeader>
      {error && <Failed error={error} />}
      {!data && !error && <Loading />}
      {data && <SetList sets={data.sets} />}
      {data && (
        <NameForm
          placeholder="Such as: small fixes in npkn"
          label="New set"
          action="Create"
          onSave={async (name) => {
            const { id } = (await createSet(name)).sets.at(-1)!
            navigate(`/sets/${id}`)
          }}
        />
      )}
      <Comparisons />
      <Reruns />
    </>
  )
}

/** Those of this set, or all. */
function Comparisons({ of }: { of?: number }) {
  const { data, error } = useComparisons()
  if (error) return <p className="text-sm text-destructive">The comparisons couldn't be loaded. {error}</p>
  return data && <ComparisonList comparisons={data.comparisons.filter(({ set }) => of === undefined || set.id === of)} />
}

/** Those of these tasks, or all. */
function Reruns({ of }: { of?: number[] }) {
  const { data, error } = useReruns()
  if (error) return <p className="text-sm text-destructive">The reruns couldn't be loaded. {error}</p>
  // A run of a comparison is on the page of that.
  return data && <RerunList reruns={data.reruns.filter(({ rerun }) => !rerun!.comparison && (of === undefined || of.includes(rerun!.of)))} />
}

export function SetList({ sets }: { sets: PastTaskSetNow[] }) {
  if (sets.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>You have no set yet</EmptyTitle>
          <EmptyDescription>Make one below, or press “Add to a set” on the page of a task that was merged. Pick tasks like the ones you usually have.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
      {sets.map(({ id, name, tasks }) => {
        const broken = tasks.filter(({ problem }) => problem).length
        return (
          <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 p-4">
            <Link href={`/sets/${id}`} className="font-semibold wrap-anywhere hover:underline">
              {name}
            </Link>
            <span className="text-muted-foreground">
              {taskCount(tasks.length)}
              {broken > 0 && <span className="text-destructive">, {broken} of them can't be run now</span>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function SetPage({ id }: { id: number }) {
  const { data, error } = useSets()
  const set = data?.sets.find((one) => one.id === id)
  const [isRenaming, setRenaming] = useState(false)
  const back = <BackLink href="/sets" label="Task sets" />
  if (!set) {
    return (
      <>
        <PageHeader title={data ? 'There is no such set' : 'Task set'} above={back} />
        {error && <Failed error={error} />}
        {!data && !error && <Loading />}
      </>
    )
  }
  return (
    <>
      <PageHeader
        title={set.name}
        above={back}
        actions={
          <>
            <Button variant="ghost" onClick={() => setRenaming(true)}>
              <PencilIcon aria-hidden data-icon="inline-start" />
              Rename
            </Button>
            <RemoveButton set={set} />
            {set.tasks.length > 0 && (
              <Button asChild variant="outline">
                <Link href={`/sets/${id}/compare`}>
                  <ScaleIcon aria-hidden data-icon="inline-start" />
                  Compare two factories
                </Link>
              </Button>
            )}
            <AddTasks set={set} />
          </>
        }
      >
        {taskCount(set.tasks.length)}
      </PageHeader>
      {isRenaming && (
        <NameForm
          placeholder="Such as: small fixes in npkn"
          label="Name"
          name={set.name}
          action="Save"
          onSave={async (name) => {
            await renameSet(id, name)
            setRenaming(false)
          }}
          onCancel={() => setRenaming(false)}
        />
      )}
      {error && <Failed error={error} />}
      <PastTaskList set={set} />
      <Comparisons of={id} />
      <Reruns of={set.tasks.map((task) => task.id)} />
    </>
  )
}

export function PastTaskList({ set }: { set: PastTaskSetNow }) {
  const [problem, setProblem] = useState<string>()
  const takeOut = async (task: number) => {
    setProblem(undefined)
    try {
      await takeOutOfSet(set.id, task)
    } catch (err) {
      setProblem((err as Error).message)
    }
  }
  if (set.tasks.length === 0) return <p className="text-sm text-muted-foreground">Nothing is in this set yet. Five to ten tasks of different kinds are a good start.</p>
  return (
    <>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>The task is still in the set</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {set.tasks.map((task) => (
          <li key={task.id} className="flex flex-col gap-2 p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
                <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
                  {task.title}
                </Link>
                <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs wrap-anywhere text-muted-foreground">
                  <span>{task.repo}</span>
                  <a href={task.pullRequest} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                    {pullRequestLabel(task.pullRequest)}
                  </a>
                  <span>
                    started from{' '}
                    <a href={`https://github.com/${task.repo}/commit/${task.start}`} target="_blank" rel="noreferrer" className="font-mono underline underline-offset-4">
                      {task.start.slice(0, 7)}
                    </a>
                  </span>
                </span>
              </div>
              <div className="flex gap-1 max-sm:-ml-3">
                {!task.problem && <RunAgain set={set.id} task={task} />}
                <Button variant="ghost" size="sm" aria-label={`Take “${task.title}” out of the set`} onClick={() => void takeOut(task.id)}>
                  Take out
                </Button>
              </div>
            </div>
            {task.problem && <p className="text-destructive">It can't be run now. {task.problem}.</p>}
            {task.undone && <p className="text-changes">It may be no good example. {undoneLabel(task.undone)}</p>}
            <Fold title={<span className="text-muted-foreground">{keptLabel(task)}</span>}>
              <WhatIsKept task={task} />
            </Fold>
          </li>
        ))}
      </ul>
    </>
  )
}

/** What there is to open. */
function keptLabel({ answers, accepted }: Kept): string {
  const count = answers.length + (accepted ? 1 : 0)
  return count === 0 ? 'The ticket' : `The ticket and ${count === 1 ? 'your answer' : `your ${count} answers`}`
}

function WhatIsKept({ task: { text, others = [], answers, accepted, releases = [], readable = [] } }: { task: Kept }) {
  return (
    <div className="flex flex-col gap-4 pt-3 pl-6">
      {text.trim() === '' ? <p className="text-muted-foreground">The ticket has only its title.</p> : <Markdown text={text} />}
      {others.length > 0 && <p>It handles {others.length + 1} issues of the same kind together.</p>}
      {(answers.length > 0 || accepted) && (
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">What you answered</h3>
          <p className="text-muted-foreground">Agents get these from the start, so they don't have to ask again.</p>
          {answers.map(({ visit, question, answer }) => (
            <div key={visit} className="flex max-w-[70ch] flex-col gap-1 wrap-anywhere">
              <p className="text-muted-foreground first-letter:uppercase">
                {visitLabel(visit)} asked: {question}
              </p>
              <p>{answer}</p>
            </div>
          ))}
          {accepted && (
            <div className="flex max-w-[70ch] flex-col gap-1 wrap-anywhere">
              <p className="text-muted-foreground first-letter:uppercase">{visitLabel(accepted.visit)} found something missing in the ticket.</p>
              <p>{accepted.note ?? 'You had the work start anyway.'}</p>
            </div>
          )}
        </section>
      )}
      {releases.length > 0 && <p className="wrap-anywhere">It needed these releases: {releases.join(', ')}.</p>}
      {readable.length > 0 && <p className="wrap-anywhere">Its agents could also read {readable.map(({ repo, commit }) => `${repo} at ${commit.slice(0, 7)}`).join(', ')}.</p>}
    </div>
  )
}

function RemoveButton({ set: { id, name } }: { set: PastTaskSetNow }) {
  const [isOpen, setOpen] = useState(false)
  const [problem, setProblem] = useState<string>()
  const remove = async (event: MouseEvent) => {
    // The dialog stays until it is known whether this worked.
    event.preventDefault()
    try {
      await removeSet(id)
      navigate('/sets')
    } catch (err) {
      setProblem((err as Error).message)
    }
  }
  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(next) => {
        setProblem(undefined)
        setOpen(next)
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="ghost">Delete</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this set?</AlertDialogTitle>
          <AlertDialogDescription>“{name}” is gone then. Its tasks stay, and you can add them to another set.</AlertDialogDescription>
        </AlertDialogHeader>
        {problem && (
          <Alert variant="destructive">
            <AlertTitle>The set wasn't deleted</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={(event) => void remove(event)}>
            Delete set
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function AddTasks({ set }: { set: PastTaskSetNow }) {
  const [isOpen, setOpen] = useState(false)
  return (
    <Sheet open={isOpen} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button>
          <PlusIcon aria-hidden data-icon="inline-start" />
          Add tasks
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full sm:max-w-xl">
        <SheetHeader className="pb-0">
          <SheetTitle>Add tasks to “{set.name}”</SheetTitle>
          <SheetDescription>These are the tasks whose pull request was merged.</SheetDescription>
        </SheetHeader>
        <PickTasks set={set} onDone={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  )
}

function PickTasks({ set, onDone }: { set: PastTaskSetNow; onDone: () => void }) {
  const { data, error } = useFinished(0)
  if (!data) return <div className="px-4">{error ? <Failed error={error} /> : <Loading />}</div>
  const there = new Set(set.tasks.map(({ id }) => id))
  return <TaskPicker tasks={data.tasks.filter(({ id, record }) => record.result === 'merged' && !there.has(id)).toReversed()} onAdd={(ids) => addToSet(set.id, ids)} onDone={onDone} />
}

interface TaskPickerProps {
  /** Newest first. */
  tasks: FinishedTask[]
  onAdd: (ids: number[]) => Promise<AddedPastTasks>
  onDone: () => void
}

export function TaskPicker({ tasks, onAdd, onDone }: TaskPickerProps) {
  const id = useId()
  const now = useNow(60_000)
  const [words, setWords] = useState('')
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  const [isAdding, setAdding] = useState(false)
  const [refused, setRefused] = useState<AddedPastTasks['refused']>([])
  const [problem, setProblem] = useState<string>()
  if (tasks.length === 0) return <p className="px-4 text-sm text-muted-foreground">There is none that isn't in this set already.</p>
  const wanted = words.trim().toLowerCase()
  const shown = tasks.filter(({ title, repo }) => `${title} ${repo}`.toLowerCase().includes(wanted))
  const add = async () => {
    setAdding(true)
    setProblem(undefined)
    try {
      const answer = await onAdd([...picked])
      setPicked(new Set())
      setRefused(answer.refused)
      if (answer.refused.length === 0) onDone()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setAdding(false)
  }
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-1 text-sm">
        {(refused.length > 0 || problem) && (
          <Alert variant="destructive">
            <AlertTitle>{problem ? "The tasks weren't added" : `${taskCount(refused.length)} couldn't be added`}</AlertTitle>
            <AlertDescription>
              {problem ?? refused.map((task) => (
                <p key={task.id} className="wrap-anywhere">
                  {task.title}: {task.why}.
                </p>
              ))}
            </AlertDescription>
          </Alert>
        )}
        <Field>
          <FieldLabel htmlFor={`${id}-words`}>Find</FieldLabel>
          <Input id={`${id}-words`} type="search" value={words} placeholder="Part of a title or a repository" onChange={(event) => setWords(event.target.value)} />
        </Field>
        {shown.length === 0 && <p className="text-muted-foreground">No task has this in its title or repository.</p>}
        <ul className="flex flex-col divide-y rounded-md bg-muted/50 px-3">
          {shown.map((task) => (
            <li key={task.id} className="py-3">
              <Field orientation="horizontal" className="items-start">
                <Checkbox
                  id={`${id}-${task.id}`}
                  checked={picked.has(task.id)}
                  disabled={isAdding}
                  onCheckedChange={(is) => setPicked((before) => new Set(is === true ? [...before, task.id] : [...before].filter((other) => other !== task.id)))}
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <FieldLabel htmlFor={`${id}-${task.id}`} className="wrap-anywhere">
                    {task.title}
                  </FieldLabel>
                  <span className="text-xs wrap-anywhere text-muted-foreground">
                    {task.repo}, merged {whenLabel(task.record.endedAt, now)}
                  </span>
                </div>
              </Field>
            </li>
          ))}
        </ul>
      </div>
      <SheetFooter className="border-t">
        <Button disabled={picked.size === 0 || isAdding} onClick={() => void add()}>
          {isAdding ? 'Getting their code' : picked.size === 0 ? 'Add tasks' : `Add ${taskCount(picked.size)}`}
        </Button>
      </SheetFooter>
    </>
  )
}
