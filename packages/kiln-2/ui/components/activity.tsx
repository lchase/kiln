import { memo, useState } from 'react'
import type { AgentLine, VisitActivity } from '../../src/task.js'
import { Markdown } from '@/components/markdown'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useActivity, useLiveActivity, type Loaded } from '@/lib/api'
import { phaseLabel } from '@/lib/task-view'

/** What an agent does right now, newest last. */
export function LiveActivity({ taskId, visit, now }: { taskId: number; visit: string; now: Date }) {
  const loaded = useLiveActivity(taskId, visit)
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">What it is doing</h3>
      {loaded.data && <p className="text-sm text-muted-foreground">{phaseLabel(loaded.data, now)}</p>}
      <Activity {...loaded} />
    </section>
  )
}

/** What an agent did, loaded only when you open it. */
export function PastActivity({ taskId, visit }: { taskId: number; visit: string }) {
  const [isOpen, setOpen] = useState(false)
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-semibold">What the agent did</summary>
      {isOpen && (
        <div className="mt-3">
          <Past taskId={taskId} visit={visit} />
        </div>
      )}
    </details>
  )
}

function Past({ taskId, visit }: { taskId: number; visit: string }) {
  const loaded = useActivity(taskId, visit)
  if (loaded.data?.lines.length === 0) return <p className="text-muted-foreground">Nothing was kept.</p>
  return <Activity {...loaded} />
}

/** How many of the newest lines show at first. */
const AT_FIRST = 12

/** The page around it draws again every second for its clocks, so this stays as it is until something new comes in. */
const Activity = memo(function Activity({ data, error }: Loaded<VisitActivity>) {
  const [showsAll, setShowsAll] = useState(false)
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>What the agent does couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }
  if (!data || data.lines.length === 0) return null
  const { lines, left } = data
  const hidden = showsAll ? 0 : Math.max(0, lines.length - AT_FIRST)
  return (
    <div className="flex flex-col gap-3 text-sm">
      {hidden > 0 && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => setShowsAll(true)}>
          Show {hidden} earlier
        </Button>
      )}
      {hidden === 0 && left > 0 && <p className="text-muted-foreground">{left} older ones are left out.</p>}
      <ol className="flex flex-col gap-2">
        {lines.slice(hidden).map((line, index) => (
          // Counted from the very first, so that an open one stays open when more come in.
          <li key={left + hidden + index} className="min-w-0">
            <Line line={line} />
          </li>
        ))}
      </ol>
    </div>
  )
})

function Line({ line: { text, isSaid, isCommand, output, hasFailed, isHelper } }: { line: AgentLine }) {
  const badges = (
    <>
      {isHelper && <Badge>helper</Badge>} {hasFailed && <Badge variant="destructive">failed</Badge>}
    </>
  )
  if (isSaid) {
    return (
      <div className="flex flex-col items-start gap-1 border-l-2 border-primary py-1 pl-3">
        {isHelper && <Badge>helper</Badge>}
        <Markdown text={text} />
      </div>
    )
  }
  const title = isCommand ? <code className="font-mono text-xs wrap-anywhere">{text}</code> : <span className="wrap-anywhere text-muted-foreground">{text}</span>
  if (!output) {
    return (
      <p className="pl-3.5">
        {title} {badges}
      </p>
    )
  }
  return (
    <details className="pl-3.5">
      <summary className="cursor-pointer">
        {title} {badges}
      </summary>
      <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap" tabIndex={0}>
        {output}
      </pre>
    </details>
  )
}
