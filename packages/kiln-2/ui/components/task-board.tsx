import { useState, type ReactNode } from 'react'
import { CheckIcon, ClockIcon, GitPullRequestIcon, InboxIcon, ListTreeIcon, LoaderCircleIcon, XIcon, type LucideIcon } from 'lucide-react'
import type { TicketPlanSummary } from '../../src/plan.js'
import type { CheckCounts, StageSummary, TaskSummary } from '../../src/task.js'
import { CurrentCheckLine, IssueLink, PullRequestLink } from '@/components/task-links'
import { Button } from '@/components/ui/button'
import { useNow } from '@/lib/api'
import { boardOf, checkCountsLabel, COLUMNS, planStatus, taskStatus, type CardStatus, type CardTone, type ColumnName, type Entry } from '@/lib/board-view'
import { Link, useQuery } from '@/lib/router'
import { kindOf, progressLabel } from '@/lib/task-view'
import { cn } from '@/lib/utils'

const HEADINGS: Record<ColumnName, { title: string; icon: LucideIcon; color?: string; empty: string }> = {
  needsYou: { title: 'Needs you', icon: InboxIcon, color: 'text-human', empty: 'Nothing waits for you.' },
  notStarted: { title: 'Not started', icon: ClockIcon, empty: 'Nothing waits to start.' },
  running: { title: 'Running', icon: LoaderCircleIcon, color: 'text-live', empty: 'No agent is working.' },
  inReview: { title: 'In review', icon: GitPullRequestIcon, empty: 'No pull request is open.' },
  finished: { title: 'Finished', icon: CheckIcon, empty: 'Nothing is finished yet.' },
}

/** Whole class names, because Tailwind looks for them in the code. */
const TONES: Record<CardTone, { block: string; label: string }> = {
  human: { block: 'bg-tint-human', label: 'text-human' },
  live: { block: 'bg-tint-live', label: 'text-live' },
  pass: { block: 'bg-tint-pass', label: 'text-pass' },
  changes: { block: 'bg-tint-changes', label: 'text-changes' },
  destructive: { block: 'bg-tint-destructive', label: 'text-destructive' },
}

/** How many finished tasks show at first, so that this column isn't far longer than the others. */
const FINISHED_AT_FIRST = 5

interface BoardProps {
  tasks: TaskSummary[]
  plans: TicketPlanSummary[]
  /** The same, whatever kind of work is picked. A plan counts all its tasks. */
  all?: { tasks: TaskSummary[]; plans: TicketPlanSummary[] }
  stages: StageSummary[]
  showsKind: boolean
}

/** Every task as a card, in a column for where it is. Kiln moves the cards, so they can't be dragged. */
export function TaskBoard({ tasks, plans, all = { tasks, plans }, stages, showsKind }: BoardProps) {
  const now = useNow(60_000)
  const [wanted, setWanted] = useQuery('plan')
  const [showsAll, setShowsAll] = useState(false)
  const planOf = new Map(all.plans.filter(({ isApproved }) => isApproved).flatMap((plan) => plan.taskIds.map((id) => [id, plan] as const)))
  const picked = all.plans.find(({ id }) => String(id) === wanted)
  const isPicked = ({ task, plan }: Entry) => (task ? planOf.get(task.id) : plan)?.id === picked?.id
  const board = boardOf(tasks, plans)

  const card = (entry: Entry) => {
    const { key, task, plan: ownPlan } = entry
    const look = { isDimmed: picked !== undefined && !isPicked(entry), isPicked: picked !== undefined && isPicked(entry) }
    if (ownPlan) {
      return (
        <BoardCard key={key} {...look} href={`/plans/${ownPlan.id}`} title={ownPlan.title} status={planStatus(ownPlan, now)}>
          <span className="wrap-anywhere">{ownPlan.repo}</span>
          <span>Plan</span>
        </BoardCard>
      )
    }
    const plan = planOf.get(task.id)
    const check = task.state === 'running' ? task.currentCheck : undefined
    return (
      <BoardCard
        key={key}
        {...look}
        href={`/tasks/${task.id}`}
        title={task.title}
        status={taskStatus(task, { now, stages, plan })}
        more={check && <CurrentCheckLine check={check} now={now} />}
        footer={plan && <PlanButton plan={plan} isPicked={look.isPicked} onPick={() => setWanted(look.isPicked ? undefined : String(plan.id))} />}
      >
        <span className="wrap-anywhere">{task.repo}</span>
        <IssueLink task={task} />
        {showsKind && <span className="wrap-anywhere">{kindOf(task).label}</span>}
      </BoardCard>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {picked && <PickedPlan plan={picked} tasks={all.tasks.filter(({ id }) => picked.taskIds.includes(id))} onClear={() => setWanted(undefined)} />}
      {/* The space around it is for the focus ring of the cards, which would be cut off. `relative` keeps its hidden words inside, which would make the page scroll sideways. */}
      <div className="relative -m-4 flex snap-x snap-mandatory scroll-px-4 items-start gap-4 overflow-x-auto p-4 md:snap-none">
        {COLUMNS.map((name) => {
          const { title, icon: Icon, color, empty } = HEADINGS[name]
          const entries = board[name]
          // The finished tasks of the picked plan always show, or it would look as if it had none.
          const shown = name === 'finished' && !showsAll ? entries.filter((entry, at) => at < FINISHED_AT_FIRST || (picked && isPicked(entry))) : entries
          return (
            <section key={name} aria-label={title} className="flex w-75 flex-none snap-start flex-col gap-3 md:w-auto md:min-w-50 md:flex-1 md:basis-0">
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <Icon aria-hidden className={cn('size-4', entries.length > 0 && color)} />
                {title}
                {entries.length > 0 && <span className="text-xs font-normal text-muted-foreground tabular-nums">{entries.length}</span>}
              </h2>
              {entries.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : <ul className="flex flex-col gap-2">{shown.map(card)}</ul>}
              {shown.length < entries.length && (
                <Button variant="outline" className="self-start" onClick={() => setShowsAll(true)}>
                  Show the other {entries.length - shown.length}
                </Button>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

interface CardProps {
  href: string
  title: string
  status: CardStatus
  /** The line under the title. */
  children: ReactNode
  more?: ReactNode
  footer?: ReactNode
  isPicked: boolean
  isDimmed: boolean
}

function BoardCard({ href, title, status, children, more, footer, isPicked, isDimmed }: CardProps) {
  const { tone, label, aside, at, pullRequest, says, checks } = status
  return (
    <li className={cn('flex flex-col rounded-md border border-transparent bg-muted/50', isPicked && 'border-ring', isDimmed && 'opacity-50')}>
      <div className="flex min-w-0 flex-col gap-1.5 px-3 pt-3 pb-2.5">
        <Link href={href} className="text-sm font-semibold wrap-anywhere hover:underline">
          {title}
        </Link>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">{children}</div>
      </div>
      {/* With a margin around it, or it would look like a card of its own. */}
      <div className={cn('flex min-w-0 flex-col items-start gap-1 text-sm', tone ? ['mx-2 mb-2 rounded-sm px-2.5 py-2', TONES[tone].block] : 'px-3 pb-3')}>
        <div className="flex w-full items-baseline justify-between gap-2 text-xs">
          <span className={cn('min-w-0 font-semibold wrap-anywhere', tone ? TONES[tone].label : 'text-muted-foreground')}>{label}</span>
          {aside && (
            <span title={at && new Date(at).toLocaleString()} className="shrink-0 font-mono tabular-nums">
              {aside}
            </span>
          )}
        </div>
        {pullRequest && <PullRequestLink url={pullRequest} />}
        {says && <span className="line-clamp-3 wrap-anywhere">{says}</span>}
        {checks && <ChecksBar counts={checks} />}
        {more && <span className="line-clamp-3 text-xs wrap-anywhere">{more}</span>}
      </div>
      {footer}
    </li>
  )
}

/** With more checks than this, a piece for each would be too narrow to see. */
const MOST_PIECES = 20

/** GitHub's checks, one piece for each. A piece that still runs is faint and pulses, so the bar is only full when they have ended. The words under it say the same. */
function ChecksBar({ counts }: { counts: CheckCounts }) {
  const { passed, failed, running } = counts
  const groups = [
    { color: 'bg-pass', count: passed },
    { color: 'bg-destructive', count: failed },
    { color: 'bg-live/30 animate-pulse motion-reduce:animate-none', count: running },
  ].filter(({ count }) => count > 0)
  const pieces = passed + failed + running > MOST_PIECES ? groups : groups.flatMap(({ color, count }) => Array.from({ length: count }, () => ({ color, count: 1 })))
  return (
    <>
      <span aria-hidden className="flex w-full gap-[3px] py-0.5">
        {pieces.map(({ color, count }, at) => (
          <span key={at} className={cn('h-1 rounded-full', color)} style={{ flex: count }} />
        ))}
      </span>
      <span className="text-xs">{checkCountsLabel(counts)}</span>
    </>
  )
}

function PlanButton({ plan, isPicked, onPick }: { plan: TicketPlanSummary; isPicked: boolean; onPick: () => void }) {
  return (
    <Button variant="ghost" size="xs" aria-pressed={isPicked} title="Show only this plan's tasks clearly" onClick={onPick} className={cn('mx-1 mb-1.5 h-auto min-h-7 max-w-full shrink self-start px-2 text-left whitespace-normal', isPicked && 'bg-accent')}>
      <ListTreeIcon aria-hidden className="size-3.5" />
      <span className="min-w-0 wrap-anywhere">
        <span className="sr-only">Plan: </span>
        {plan.title}
      </span>
    </Button>
  )
}

function PickedPlan({ plan, tasks, onClear }: { plan: TicketPlanSummary; tasks: TaskSummary[]; onClear: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="inline-flex items-center gap-2 font-semibold wrap-anywhere">
        <ListTreeIcon aria-hidden className="size-4 shrink-0" />
        {plan.title}
      </span>
      <span className="text-muted-foreground">
        {plan.isPaused && 'Paused, '}
        {progressLabel(tasks)}
      </span>
      <Link href={`/plans/${plan.id}`} className="underline underline-offset-4">
        Open the plan
      </Link>
      <Button variant="outline" size="sm" onClick={onClear}>
        <XIcon aria-hidden /> Clear
      </Button>
    </div>
  )
}
