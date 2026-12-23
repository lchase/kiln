import { useState, type FormEvent } from 'react'
import type { FactorySummary, StageSummary } from '../../src/task.js'
import { PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { addTask, useFactory } from '@/lib/api'
import { Link, navigate } from '@/lib/router'

export function NewTaskPage() {
  const { data: factory, error } = useFactory()
  return (
    <>
      <PageHeader
        title="New task"
        above={
          <Link href="/" className="text-sm hover:underline">
            ← Tasks
          </Link>
        }
      >
        Describe the work, and Kiln takes it through your workflow
      </PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Kiln can't take new tasks now</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {factory && factory.problems.length > 0 && (
        <Alert variant="changes">
          <AlertTitle>Your factory folder has mistakes, so new tasks use its last good version</AlertTitle>
          <AlertDescription>{factory.problems.join('\n')}</AlertDescription>
        </Alert>
      )}
      {factory && (
        <div className="grid items-start gap-5 lg:grid-cols-[1fr_20rem]">
          <TaskForm factory={factory} />
          <NextSteps factory={factory} />
        </div>
      )}
    </>
  )
}

function TaskForm({ factory }: { factory: FactorySummary }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name)).trim()
    setSending(true)
    setProblem(undefined)
    try {
      await addTask({ repo: value('repo'), title: value('title'), text: value('text') })
      navigate('/')
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={(event) => void submit(event)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="title">Title</FieldLabel>
              <Input id="title" name="title" required pattern=".*\S.*" autoFocus autoComplete="off" />
            </Field>
            <Field>
              <FieldLabel htmlFor="text">What should be done, and how will you know it works?</FieldLabel>
              <Textarea id="text" name="text" required className="min-h-40" aria-describedby="text-help" />
              <FieldDescription id="text-help">
                Describe the change, then list what must be true when it is finished. The agents see it as you write it.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="repo">Repo</FieldLabel>
              <NativeSelect id="repo" name="repo">
                {factory.repositories.map((repo) => (
                  <NativeSelectOption key={repo}>{repo}</NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {problem && (
              <Alert variant="destructive">
                <AlertTitle>The task wasn't added</AlertTitle>
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" className="self-end" disabled={sending}>
              Add task
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}

function NextSteps({ factory }: { factory: FactorySummary }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>What happens next</CardTitle>
        <CardDescription>Workflow: {factory.name}</CardDescription>
      </CardHeader>
      <CardContent>
        <Stages stages={factory.stages} />
      </CardContent>
    </Card>
  )
}

function Stages({ stages }: { stages: StageSummary[] }) {
  return (
    <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
      {stages.flatMap(({ name, displayName, worker, approvals, stages: inside }) => [
        <li key={name}>
          {displayName ?? name} <span className="text-muted-foreground">{inside ? 'led by' : 'by'} {worker}</span>
          {inside && (
            <div className="mt-2">
              <Stages stages={inside} />
            </div>
          )}
        </li>,
        ...approvals.map((approval) => (
          <li key={`${name}/${approval.name}`} className="font-semibold">
            Ask you: {approval.question}
          </li>
        )),
      ])}
    </ol>
  )
}
