import { openBlockers, reposOf, type PlanStep, type TicketPlanDetails } from '../../src/plan.js'
import { keyLabel } from '../../src/task.js'
import { layOut, NODE, stepLabel } from '@/lib/plan-graph'
import { stateLabel, stateTone, type Tone } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** A normal state has no color. */
const COLORS: Partial<Record<Tone, string>> = { human: 'text-human', live: 'text-live', destructive: 'text-destructive' }

/** Draws what runs side by side and what waits. The list of tickets says the same in words, so a screen reader skips the boxes. */
export function PlanGraph({ details: { plan, tasks }, steps }: { details: TicketPlanDetails; steps: PlanStep[] }) {
  const tickets = new Map(plan.tickets.map((ticket) => [ticket.key, ticket]))
  const isAcross = reposOf(plan).length > 1
  const needsRelease = (from: string, to: string) => tickets.get(to)?.needsRelease?.includes(from) ?? false
  const { places, lines, width, height } = layOut(steps, (key) => openBlockers(tickets.get(key), plan.approved, tasks), needsRelease)
  return (
    // It takes the focus, so that the arrow keys can scroll it.
    <div role="region" aria-label="A drawing of the steps. The list of tickets says the same." tabIndex={0} className="overflow-x-auto rounded-md bg-muted/50 p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <div aria-hidden className="relative mb-2 h-5 text-sm font-semibold" style={{ width }}>
        {steps.map((step, at) => (
          <span key={at} className="absolute" style={{ left: places.get(step.tickets[0]?.key ?? step.outside[0] ?? '')?.x, width: NODE.width }}>
            {step.tickets.length > 0 ? stepLabel(at, plan.approved !== undefined) : 'Not in this plan'}
          </span>
        ))}
      </div>
      <div aria-hidden className="relative" style={{ width, height }}>
        <svg width={width} height={height} className="absolute inset-0 fill-none stroke-muted-foreground">
          {lines.map(({ from, to, path }) => (
            <path key={`${from} ${to}`} d={path} {...(needsRelease(from, to) ? { strokeDasharray: '0 6', strokeWidth: 3, strokeLinecap: 'round' } : tickets.has(from) ? {} : { strokeDasharray: '4 4' })} />
          ))}
        </svg>
        {[...places].map(([key, { x, y }]) => {
          const task = tasks[key]
          const isInside = tickets.has(key)
          const repo = isInside && isAcross && (tickets.get(key)?.repo ?? plan.repo).split('/')[1]
          const note = [!isInside && 'Not in this plan', repo, task && stateLabel(task.state)].filter(Boolean).join(', ')
          return (
            <div key={key} className={cn('absolute flex flex-col justify-center rounded-md border bg-card px-3 text-sm', !isInside && 'border-dashed')} style={{ left: x, top: y, ...NODE }}>
              <span className={cn('font-medium', note ? 'truncate' : 'line-clamp-2')}>{tickets.get(key)?.title ?? task?.title ?? keyLabel(key)}</span>
              {note && <span className={cn('truncate text-xs', (task && COLORS[stateTone(task.state)]) ?? 'text-muted-foreground')}>{note}</span>}
            </div>
          )
        })}
      </div>
      {lines.some(({ from, to }) => needsRelease(from, to)) && <p aria-hidden className="mt-4 text-sm text-muted-foreground">A dotted line waits for a release, not only for the merge.</p>}
    </div>
  )
}
