import { RotateCcwIcon } from 'lucide-react'
import type { RerunSummary } from '../../src/past-tasks.js'
import { Badge } from '@/components/ui/badge'
import { useNow } from '@/lib/api'
import { Link } from '@/lib/router'
import { costLabel, factoryLabel, stateLabel, stateTone, waitLabel, whenLabel } from '@/lib/task-view'

/** Past tasks that ran again, newest first. Shows nothing when there is none. */
export function RerunList({ reruns }: { reruns: RerunSummary[] }) {
  const now = useNow(60_000)
  if (reruns.length === 0) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <RotateCcwIcon aria-hidden className="size-4" />
        Reruns
      </h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {reruns.map((task) => (
          <li key={task.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-4">
            <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
              <Link href={`/reruns/${task.id}`} className="font-semibold wrap-anywhere hover:underline">
                {task.title}
              </Link>
              <span className="text-xs wrap-anywhere text-muted-foreground">
                {whenLabel(task.createdAt, now)}, on {factoryLabel(task.rerun!)}
              </span>
            </div>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {task.questions > 0 && <span className="text-xs text-muted-foreground">{task.questions === 1 ? 'Decided 1 question itself' : `Decided ${task.questions} questions itself`}</span>}
              {task.record && <span className="font-mono text-xs tabular-nums">{waitLabel(task.record.totalMs)}</span>}
              <span className="font-mono text-xs tabular-nums">{costLabel(task.usage)}</span>
              <Badge variant={stateTone(task.state)}>{stateLabel(task.state)}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
