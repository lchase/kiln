import { useId } from 'react'
import type { TaskSummary } from '../../src/task.js'
import { nameLabel } from '../../src/task.js'
import type { Way, WorkflowDetails } from '../../src/workflow.js'
import { Loading } from '@/components/loading'
import { PageHeader } from '@/components/page-header'
import { StageDetails } from '@/components/stage-details'
import { WorkflowDrawing } from '@/components/workflow-drawing'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useIsMobile } from '@/hooks/use-mobile'
import { useWorkflow } from '@/lib/api'
import { Link, useQuery } from '@/lib/router'
import { listLabel, taskCount } from '@/lib/task-view'
import { findStage, placeOf, stageLabel, wayLabel } from '@/lib/workflow-view'

/** Below this, there is no room for the details beside the drawing. */
const WIDE = 1024

export function WorkflowPage({ tasks }: { tasks: TaskSummary[] }) {
  const { data, error } = useWorkflow()
  return (
    <>
      <PageHeader title="Workflow">{data && <span>What new tasks go through in “{data.name}”, version {data.version.slice(0, 7)}. You change it in the factory's files.</span>}</PageHeader>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The workflow couldn't be loaded</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!data && !error && <Loading />}
      {data && <Workflow details={data} tasks={tasks} />}
    </>
  )
}

export function Workflow({ details: { ways, problems }, tasks }: { details: WorkflowDetails; tasks: TaskSummary[] }) {
  const [wanted, setWanted] = useQuery('from')
  const [picked, setPicked] = useQuery('stage')
  const isNarrow = useIsMobile(WIDE)
  const way = ways.find(({ key }) => key === wanted) ?? ways[0]
  if (!way) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>There is nothing to draw</EmptyTitle>
          <EmptyDescription>The factory has no blueprint of its own.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  const placed = tasks.flatMap((task) => {
    const place = placeOf(task, ways)
    return place ? [{ task, ...place }] : []
  })
  const here = placed.filter((each) => each.way === way.key)
  const elsewhere = here.filter(({ path }) => path === undefined)
  const tasksAt = new Map<string, TaskSummary[]>()
  for (const { task, path } of here) if (path !== undefined) tasksAt.set(path, [...(tasksAt.get(path) ?? []), task])
  const chosen = picked !== undefined ? findStage(way.group, picked) : undefined
  // Beside the drawing there is always something to read. On a phone it covers the drawing, so it waits until you pick.
  const path = chosen ? picked : isNarrow ? undefined : way.group.stages[0]?.name
  const stage = path === undefined ? undefined : findStage(way.group, path)
  const details = path !== undefined && <StageDetails key={`${way.key} ${path}`} way={way} path={path} tasks={tasksAt.get(path)} />
  const hasJudged = hasForeman(way)
  return (
    <>
      {problems.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>The factory's files have mistakes now</AlertTitle>
          <AlertDescription>
            <p>This is the last version without any. New tasks run on it.</p>
            {problems.map((problem) => (
              <p key={problem}>{problem}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex items-start gap-8">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {ways.length > 1 && (
            <WayPicker
              ways={ways}
              way={way}
              counts={new Map(ways.map(({ key }) => [key, placed.filter((each) => each.way === key).length]))}
              onChange={(key) => {
                setPicked(undefined)
                setWanted(key === ways[0]?.key ? undefined : key)
              }}
            />
          )}
          {way.key === 'start' && way.automations.length > 0 && <p className="text-sm text-muted-foreground">Tasks from {listLabel(way.automations.map((name) => `“${nameLabel(name)}”`))} begin here too.</p>}
          <WorkflowDrawing way={way} tasks={tasksAt} selected={path} onSelect={setPicked} />
          <p className="text-sm text-muted-foreground">
            Pick a stage to read about it. {hasJudged && 'A dashed line is one that the foreman decides about. All others follow fixed rules. '}Lines on the left go back.
          </p>
          {elsewhere.length > 0 && (
            <p className="text-sm">
              {taskCount(elsewhere.length)} {elsewhere.length === 1 ? 'runs' : 'run'} on an older version, at a stage that isn't here:{' '}
              {elsewhere.map(({ task: { id, title } }, at) => (
                <span key={id}>
                  {at > 0 && ', '}
                  <Link href={`/tasks/${id}`} className="underline underline-offset-4">
                    #{id} {title}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </div>
        {!isNarrow && stage && (
          <aside aria-label="The picked stage" className="flex w-96 shrink-0 flex-col gap-4">
            <div>
              <h2 className="text-base font-semibold">{stageLabel(stage.stage)}</h2>
              {stage.around && <p className="text-xs text-muted-foreground">In {stage.around}</p>}
            </div>
            {details}
          </aside>
        )}
      </div>
      {isNarrow && (
        <Sheet open={stage !== undefined} onOpenChange={(open) => !open && setPicked(undefined)}>
          <SheetContent side="bottom" className="max-h-[80svh] overflow-y-auto">
            <SheetHeader className="pb-0">
              <SheetTitle>{stage && stageLabel(stage.stage)}</SheetTitle>
              <SheetDescription>{stage?.around ? `In ${stage.around}` : 'A stage of the workflow'}</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-6">{details}</div>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}

const hasForeman = ({ group }: Way): boolean => {
  const judges = (of: Way['group']): boolean => [...of.start, ...of.stages.flatMap(({ routes }) => routes)].some(({ how }) => how === 'foreman') || of.stages.some((stage) => stage.group !== undefined && judges(stage.group))
  return judges(group)
}

function WayPicker({ ways, way, counts, onChange }: { ways: Way[]; way: Way; counts: ReadonlyMap<string, number>; onChange: (key: string) => void }) {
  const id = useId()
  return (
    <Field orientation="horizontal" className="w-auto items-center">
      <FieldLabel htmlFor={id} className="flex-none self-center">Kind of work</FieldLabel>
      <Select value={way.key} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-64">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {ways.map((each) => (
              <SelectItem key={each.key} value={each.key}>
                {wayLabel(each)}
                {counts.get(each.key) ? ` (${taskCount(counts.get(each.key)!)})` : ''}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}
