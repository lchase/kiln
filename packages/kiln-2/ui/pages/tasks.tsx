import type { TaskSummary } from '../../src/task.js'
import { PageHeader } from '@/components/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { costLabel, sourceLabel, stateLabel, stateTone, totals, visitLabel, whenLabel } from '@/lib/task-view'

const newTask = (
  <Button asChild>
    <Link href="/tasks/new">New task</Link>
  </Button>
)

export function TasksPage({ tasks }: { tasks: TaskSummary[] }) {
  return (
    <>
      <PageHeader title="Tasks" actions={newTask}>
        Every piece of work Kiln has taken in, newest first
      </PageHeader>
      {tasks.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No tasks yet</EmptyTitle>
            <EmptyDescription>Add the first one, or let Kiln take them from one of your sources, and watch it go through your workflow here.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Totals tasks={tasks} />
          <TaskTable tasks={tasks} />
        </>
      )}
    </>
  )
}

function Totals({ tasks }: { tasks: TaskSummary[] }) {
  const { running, queued, waiting, usage } = totals(tasks)
  const tiles = [
    ['Running', running],
    ['Queued', queued],
    ['Waiting on you', waiting],
    ['Spent so far', costLabel(usage)],
  ]
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map(([label, value]) => (
        <Card key={label} className="gap-1 py-4">
          <CardHeader className="gap-1 px-4">
            <CardDescription>{label}</CardDescription>
            <CardTitle className="text-2xl">{value}</CardTitle>
          </CardHeader>
        </Card>
      ))}
    </div>
  )
}

function TaskTable({ tasks }: { tasks: TaskSummary[] }) {
  // Only to turn "14:05" into "Yesterday" at midnight.
  const now = useNow(60_000)
  return (
    <Card className="overflow-hidden py-0">
      <CardContent className="px-0">
        <Table className="min-w-3xl">
          <TableHeader>
            <TableRow>
              {['Task', 'Source', 'Stage', 'Status', 'Added'].map((name) => (
                <TableHead key={name}>{name}</TableHead>
              ))}
              <TableHead className="text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tasks.map((task) => (
              <TableRow key={task.id}>
                <TableCell className="w-2/5">
                  <Link href={`/tasks/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
                    {task.title}
                  </Link>
                  <div className="text-xs text-muted-foreground">{task.repo}</div>
                </TableCell>
                <TableCell>{sourceLabel(task)}</TableCell>
                <TableCell>{task.visit ? visitLabel(task.visit) : '–'}</TableCell>
                <TableCell>
                  <Badge variant={stateTone(task.state)}>{stateLabel(task.state)}</Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <time dateTime={task.createdAt} title={new Date(task.createdAt).toLocaleString()}>
                    {whenLabel(task.createdAt, now)}
                  </time>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{costLabel(task.usage)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}
