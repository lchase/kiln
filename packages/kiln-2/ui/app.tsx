import { inboxCount } from '../src/open-pull-request.js'
import type { WaitingSuggestion } from '../src/improvements.js'
import type { TicketPlanSummary } from '../src/plan.js'
import { hasEnded, type PlanWindow } from '../src/task.js'
import { AppSidebar } from '@/components/app-sidebar'
import { LimitAlert } from '@/components/limit-alert'
import { Loading } from '@/components/loading'
import { SetupAlert } from '@/components/setup-alert'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { useLimits, useLiveTasks, usePlans, useWaitingSuggestions, useSetup, useSources } from '@/lib/api'
import { Link, usePath } from '@/lib/router'
import { hasProblem } from '@/lib/task-view'
import { AutomationsPage } from '@/pages/automations'
import { ComparedTaskPage, ComparePage, ComparisonPage } from '@/pages/comparisons'
import { InboxPage } from '@/pages/inbox'
import { NewTaskPage } from '@/pages/new-task'
import { PlanPage } from '@/pages/plan'
import { ResultsPage } from '@/pages/results'
import { RerunPage } from '@/pages/rerun'
import { ScoresPage } from '@/pages/scores'
import { ProblemPage, ProblemsPage } from '@/pages/problems'
import { SetbacksPage } from '@/pages/setbacks'
import { SetPage, SetsPage } from '@/pages/sets'
import { TaskPage } from '@/pages/task'
import { TasksPage } from '@/pages/tasks'
import { TestSuggestionPage } from '@/pages/test-suggestion'
import { CompareVersionsPage, VersionsPage } from '@/pages/versions'
import { WorkflowPage } from '@/pages/workflow'

export function App() {
  const path = usePath()
  const { tasks, connected } = useLiveTasks()
  const sources = useSources()
  const setup = useSetup()
  const limits = useLimits()
  const plans = usePlans().data?.plans ?? []
  const troubled = sources.data?.sources.filter(hasProblem).length ?? 0
  const suggestions = useWaitingSuggestions().data?.waiting ?? []
  const waiting = inboxCount(tasks ?? []) + plans.filter(({ asks }) => asks).length + suggestions.length

  return (
    <SidebarProvider defaultOpen={wasOpen()}>
      <AppSidebar path={path} waiting={waiting} troubled={troubled} />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b bg-card px-4 md:hidden">
          <SidebarTrigger />
          <span className="flex-1 font-semibold">Kiln 2.0</span>
          {waiting > 0 && (
            <Button asChild variant="ghost" size="sm">
              <Link href="/inbox">
                Inbox <Badge variant="human" className="rounded-full">{waiting}</Badge>
              </Link>
            </Button>
          )}
        </header>
        <div className="mx-auto flex w-full max-w-[100rem] min-w-0 flex-col gap-6 p-4 md:px-9 md:py-7">
          {!connected && (
            <Alert variant="changes">
              <AlertTitle>Not connected to Kiln</AlertTitle>
              <AlertDescription>What you see may be out of date. This page keeps trying to connect again.</AlertDescription>
            </Alert>
          )}
          <SetupAlert problems={setup.data?.problems ?? []} />
          {limits.data?.pause && <LimitAlert pause={limits.data.pause} />}
          <Page path={path} tasks={tasks} sources={sources} plans={plans} suggestions={suggestions} windows={limits.data?.windows} />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

/** The sidebar leaves this when you fold it. */
const wasOpen = () => !document.cookie.includes('sidebar_state=false')

interface PageProps {
  path: string
  tasks: ReturnType<typeof useLiveTasks>['tasks']
  sources: ReturnType<typeof useSources>
  plans: TicketPlanSummary[]
  suggestions: WaitingSuggestion[]
  windows?: PlanWindow[]
}

function Page({ path, tasks, sources, plans, suggestions, windows }: PageProps) {
  if (path === '/') return tasks ? <TasksPage tasks={tasks} plans={plans} sources={sources.data?.sources ?? []} windows={windows} /> : <Loading />
  if (path === '/inbox') return tasks ? <InboxPage tasks={tasks} plans={plans} suggestions={suggestions} /> : <Loading />
  // It was called Sources before.
  if (path === '/automations' || path === '/sources') return <AutomationsPage {...sources} />
  if (path === '/workflow') return <WorkflowPage tasks={tasks ?? []} />
  if (path.startsWith('/results')) {
    if (!tasks) return <Loading />
    const ended = tasks.reduce((sum, { state, position }) => (hasEnded(state) ? sum + position : sum), 0)
    if (path === '/results') return <ResultsPage version={ended} />
    if (path === '/results/setbacks') return <SetbacksPage version={ended} />
    if (path === '/results/problems') return <ProblemsPage />
    const problem = Number(/^\/results\/problems\/(\d+)$/.exec(path)?.[1])
    if (problem) return <ProblemPage key={problem} id={problem} />
    const suggestion = Number(/^\/results\/problems\/\d+\/test\/(\d+)$/.exec(path)?.[1])
    if (suggestion) return <TestSuggestionPage key={suggestion} id={suggestion} />
    if (path === '/results/versions') return <VersionsPage version={ended} />
    if (path === '/results/versions/compare') return <CompareVersionsPage version={ended} />
  }
  if (path === '/scores') return tasks ? <ScoresPage version={tasks.filter(({ state }) => hasEnded(state)).length} /> : <Loading />
  if (path === '/sets') return <SetsPage />
  const [, inComparison, compared] = /^\/comparisons\/(\d+)\/tasks\/(\d+)$/.exec(path) ?? []
  if (compared) return <ComparedTaskPage key={path} id={Number(inComparison)} task={Number(compared)} />
  const comparison = Number(/^\/comparisons\/(\d+)$/.exec(path)?.[1])
  if (comparison) return <ComparisonPage id={comparison} />
  const toCompare = Number(/^\/sets\/(\d+)\/compare$/.exec(path)?.[1])
  if (toCompare) return <ComparePage key={toCompare} set={toCompare} />
  const rerun = Number(/^\/reruns\/(\d+)$/.exec(path)?.[1])
  if (rerun) return <RerunPage key={`rerun ${rerun}`} id={rerun} />
  const set = Number(/^\/sets\/(\d+)$/.exec(path)?.[1])
  if (set) return <SetPage key={set} id={set} />
  if (path === '/tasks/new') return <NewTaskPage />

  const plan = Number(/^\/plans\/(\d+)$/.exec(path)?.[1])
  if (plan) return <PlanPage key={plan} id={plan} />

  const id = Number(/^\/tasks\/(\d+)$/.exec(path)?.[1])
  // Until Kiln has sent the tasks, this one may exist.
  if (id && !tasks) return <Loading />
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
