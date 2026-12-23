import { ThemePicker } from '@/components/theme-picker'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useLiveTasks } from '@/lib/api'
import { Link, usePath } from '@/lib/router'
import { NewTaskPage } from '@/pages/new-task'
import { TaskPage } from '@/pages/task'
import { TasksPage } from '@/pages/tasks'

export function App() {
  const path = usePath()
  const { tasks, connected } = useLiveTasks()

  return (
    <div className="flex min-h-svh flex-col md:flex-row">
      <aside className="flex shrink-0 items-center gap-4 border-b bg-card p-4 md:w-58 md:flex-col md:items-stretch md:gap-6 md:border-r md:border-b-0">
        <span className="px-2 font-semibold">Kiln 2.0</span>
        <nav aria-label="Main" className="flex flex-1 flex-col">
          <Button asChild variant="secondary" className="justify-start">
            <Link href="/" aria-current={path === '/' ? 'page' : undefined}>
              Tasks
            </Link>
          </Button>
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
        <Page path={path} tasks={tasks} />
      </main>
    </div>
  )
}

function Page({ path, tasks }: { path: string; tasks: ReturnType<typeof useLiveTasks>['tasks'] }) {
  if (path === '/') return tasks && <TasksPage tasks={tasks} />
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
