import type { ReactNode } from 'react'
import { needsYou } from '../src/task.js'
import { SetupAlert } from '@/components/setup-alert'
import { ThemePicker } from '@/components/theme-picker'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useLiveTasks, useSetup, useSources } from '@/lib/api'
import { Link, usePath } from '@/lib/router'
import { hasProblem } from '@/lib/task-view'
import { InboxPage } from '@/pages/inbox'
import { NewTaskPage } from '@/pages/new-task'
import { SourcesPage } from '@/pages/sources'
import { TaskPage } from '@/pages/task'
import { TasksPage } from '@/pages/tasks'

export function App() {
  const path = usePath()
  const { tasks, connected } = useLiveTasks()
  const sources = useSources()
  const setup = useSetup()
  const troubled = sources.data?.sources.filter(hasProblem).length ?? 0
  const waiting = tasks?.filter(({ state }) => needsYou(state)).length ?? 0

  return (
    <div className="flex min-h-svh flex-col md:flex-row">
      <aside className="flex shrink-0 flex-wrap items-center gap-4 border-b bg-card p-4 md:w-58 md:flex-col md:flex-nowrap md:items-stretch md:gap-6 md:border-r md:border-b-0">
        <span className="px-2 font-semibold">Kiln 2.0</span>
        <nav aria-label="Main" className="flex flex-1 gap-1 md:flex-col">
          <NavLink href="/inbox" active={path === '/inbox'}>
            Inbox
            {waiting > 0 && (
              <Badge variant="changes" aria-label={`${waiting} waiting`}>
                {waiting}
              </Badge>
            )}
          </NavLink>
          <NavLink href="/" active={path === '/' || path.startsWith('/tasks')}>
            Tasks
          </NavLink>
          <NavLink href="/sources" active={path === '/sources'}>
            Sources
            {troubled > 0 && (
              <Badge variant="destructive" aria-label={`${troubled} with a problem`}>
                {troubled}
              </Badge>
            )}
          </NavLink>
        </nav>
        <ThemePicker />
      </aside>
      <main className="flex min-w-0 flex-1 flex-col gap-6 p-4 md:px-9 md:py-7">
        {!connected && (
          <Alert variant="changes">
            <AlertTitle>Not connected to Kiln</AlertTitle>
            <AlertDescription>What you see may be out of date. This page keeps trying to connect again.</AlertDescription>
          </Alert>
        )}
        <SetupAlert problems={setup.data?.problems ?? []} />
        <Page path={path} tasks={tasks} sources={sources} />
      </main>
    </div>
  )
}

function NavLink({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Button asChild variant={active ? 'secondary' : 'ghost'} className="justify-between">
      <Link href={href} aria-current={active ? 'page' : undefined}>
        {children}
      </Link>
    </Button>
  )
}

interface PageProps {
  path: string
  tasks: ReturnType<typeof useLiveTasks>['tasks']
  sources: ReturnType<typeof useSources>
}

function Page({ path, tasks, sources }: PageProps) {
  if (path === '/') return tasks && <TasksPage tasks={tasks} />
  if (path === '/inbox') return tasks && <InboxPage tasks={tasks} />
  if (path === '/sources') return <SourcesPage {...sources} />
  if (path === '/tasks/new') return <NewTaskPage />

  const id = Number(/^\/tasks\/(\d+)$/.exec(path)?.[1])
  // Until Kiln has sent the tasks, this one may exist.
  if (id && !tasks) return null
  const task = tasks?.find((candidate) => candidate.id === id)
  if (task) return <TaskPage key={id} summary={task} />
  return (
    <Alert>
      <AlertTitle>There is nothing here</AlertTitle>
      <AlertDescription>
        <Link href="/" className="underline underline-offset-4">
          Go to your tasks
        </Link>
      </AlertDescription>
    </Alert>
  )
}
