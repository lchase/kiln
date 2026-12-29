import { useState, type FormEvent } from 'react'
import { FileTextIcon, FolderIcon, GitPullRequestIcon, PencilIcon } from 'lucide-react'
import { isRead } from '../../src/plan.js'
import { nameLabel, type FactorySummary, type StageSummary, type Task } from '../../src/task.js'
import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { addFile, addFolder, addLink, addTask, useFactory } from '@/lib/api'
import { Link, navigate } from '@/lib/router'

export function NewTaskPage() {
  const { data: factory, error } = useFactory()
  const [tab, setTab] = useState('write')
  return (
    <>
      <PageHeader
        title="New task"
        above={
          <BackLink />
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
      {!factory && !error && <Loading />}
      {factory && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
          {/* Both stay on the page, so that what you wrote is still there after a look at the other. */}
          <Tabs value={tab} onValueChange={setTab} className="gap-4">
            {/* On a phone the names don't fit, so they scroll. */}
            <div className="overflow-x-auto">
              <TabsList aria-label="How to add it">
                <TabsTrigger value="write">
                  <PencilIcon aria-hidden /> Write it here
                </TabsTrigger>
                <TabsTrigger value="file">
                  <FileTextIcon aria-hidden /> Add a file
                </TabsTrigger>
                <TabsTrigger value="folder">
                  <FolderIcon aria-hidden /> Add a folder
                </TabsTrigger>
                <TabsTrigger value="review">
                  <GitPullRequestIcon aria-hidden /> Review a pull request
                </TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="write" forceMount className="data-[state=inactive]:hidden">
              <TaskForm factory={factory} />
            </TabsContent>
            <TabsContent value="file" forceMount className="data-[state=inactive]:hidden">
              <FileForm factory={factory} />
            </TabsContent>
            <TabsContent value="folder" forceMount className="data-[state=inactive]:hidden">
              <FolderForm factory={factory} />
            </TabsContent>
            <TabsContent value="review" forceMount className="data-[state=inactive]:hidden">
              <LinkForm />
            </TabsContent>
          </Tabs>
          {/* A review goes its own way. */}
          {tab !== 'review' && <NextSteps factory={factory} />}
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
      const { task } = await addTask({ repo: value('repo'), title: value('title'), text: value('text') })
      navigate(`/tasks/${task.id}`)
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
            <RepoField id="repo" factory={factory} />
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

function FileForm({ factory }: { factory: FactorySummary }) {
  const [problem, setProblem] = useState<string>()
  const [existing, setExisting] = useState<Task>()
  const [sending, setSending] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const file = form.get('file') as File
    setSending(true)
    setProblem(undefined)
    setExisting(undefined)
    try {
      const { task, result } = await addFile(String(form.get('repo')), { name: file.name, text: await file.text() })
      if (result !== 'already added') return navigate(`/tasks/${task.id}`)
      setExisting(task)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Add a markdown file</CardTitle>
        <CardDescription>One ticket in one file, such as those the to-tickets skill writes</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void submit(event)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="file">File</FieldLabel>
              <Input id="file" name="file" type="file" accept=".md,.markdown" required />
            </Field>
            <RepoField id="file-repo" factory={factory} />
            {problem && (
              <Alert variant="destructive">
                <AlertTitle>The file wasn't added</AlertTitle>
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            {existing && (
              <Alert>
                <AlertTitle>This file already has a task</AlertTitle>
                <AlertDescription>
                  <Link href={`/tasks/${existing.id}`} className="underline underline-offset-4">
                    {existing.title}
                  </Link>
                </AlertDescription>
              </Alert>
            )}
            <Button type="submit" className="self-end" disabled={sending}>
              Add file
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}

function LinkForm() {
  const [problem, setProblem] = useState<string>()
  const [existing, setExisting] = useState<Task>()
  const [sending, setSending] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const link = String(new FormData(event.currentTarget).get('link')).trim()
    setSending(true)
    setProblem(undefined)
    setExisting(undefined)
    try {
      const { task, result } = await addLink(link)
      if (result !== 'already added') return navigate(`/tasks/${task.id}`)
      setExisting(task)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Review a pull request</CardTitle>
        <CardDescription>Kiln only reads it. It never pushes to it</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void submit(event)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="link">Link</FieldLabel>
              <Input id="link" name="link" type="url" required autoComplete="off" placeholder="https://github.com/owner/name/pull/12" aria-describedby="link-help" />
              <FieldDescription id="link-help">
                It can be yours, a draft, or from somebody who can't write to the repo. Agents then run that person's code in the sandbox.
              </FieldDescription>
            </Field>
            {problem && (
              <Alert variant="destructive">
                <AlertTitle>The pull request wasn't added</AlertTitle>
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            {existing && (
              <Alert>
                <AlertTitle>This pull request already has a task</AlertTitle>
                <AlertDescription>
                  <Link href={`/tasks/${existing.id}`} className="underline underline-offset-4">
                    {existing.title}
                  </Link>
                </AlertDescription>
              </Alert>
            )}
            <Button type="submit" className="self-end" disabled={sending}>
              Add pull request
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}

function FolderForm({ factory }: { factory: FactorySummary }) {
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setSending(true)
    setProblem(undefined)
    try {
      // The browser gives every file with its path, starting with the folder that you picked.
      const picked = (form.getAll('folder') as File[]).map((file) => ({ file, name: file.webkitRelativePath.replace(/^[^/]*\//, '') }))
      const files = await Promise.all(picked.filter(({ name }) => isRead(name)).map(async ({ file, name }) => ({ name, text: await file.text() })))
      const folder = picked[0]?.file.webkitRelativePath.split('/')[0] ?? ''
      const { plan } = await addFolder(String(form.get('repo')), folder, files)
      navigate(`/plans/${plan.id}`)
    } catch (err) {
      setProblem((err as Error).message)
      setSending(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Add a folder of tickets</CardTitle>
        <CardDescription>Kiln reads them together as one plan. Nothing starts yet</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void submit(event)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="folder">Folder</FieldLabel>
              <Input id="folder" name="folder" type="file" webkitdirectory="" required aria-describedby="folder-help" />
              <FieldDescription id="folder-help">
                Such as the one that the to-tickets skill writes. Kiln reads the markdown files at its top, and in a folder named issues or tickets inside it.
              </FieldDescription>
            </Field>
            <RepoField id="folder-repo" factory={factory} />
            {problem && (
              <Alert variant="destructive">
                <AlertTitle>The folder wasn't added</AlertTitle>
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" className="self-end" disabled={sending}>
              Add folder
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}

function RepoField({ id, factory }: { id: string; factory: FactorySummary }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>Repo</FieldLabel>
      <Select name="repo" defaultValue={factory.repositories[0]}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {factory.repositories.map((repo) => (
              <SelectItem key={repo} value={repo}>
                {repo}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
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
          {displayName ?? nameLabel(name)} <span className="text-muted-foreground">{inside ? 'led by' : 'by'} {worker}</span>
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
