import { UserRoundIcon } from 'lucide-react'
import type { TaskSummary } from '../../src/task.js'
import type { Way } from '../../src/workflow.js'
import { Link } from '@/lib/router'
import { arrowOf, drawWay, pathOf, type Box, type Line } from '@/lib/workflow-view'
import { stateTone, taskCount, type Tone } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** A normal state has no color. */
const COLORS: Partial<Record<Tone, string>> = { human: 'text-human', live: 'text-live', destructive: 'text-destructive' }

interface WorkflowDrawingProps {
  way: Way
  /** The tasks at each place, by its path. */
  tasks: ReadonlyMap<string, TaskSummary[]>
  selected?: string
  onSelect: (path: string) => void
}

/** Draws where work can go. What a button opens says the same in words, so a screen reader skips the lines. */
export function WorkflowDrawing({ way, tasks, selected, onSelect }: WorkflowDrawingProps) {
  const { boxes, lines, width, height } = drawWay(way)
  const isPicked = ({ from }: Line) => from === selected
  return (
    <div role="region" aria-label="A drawing of the stages" tabIndex={0} className="overflow-x-auto rounded-md bg-muted/50 p-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      <div className="relative mx-auto" style={{ width, height }}>
        {boxes.filter(({ kind }) => kind === 'group').map((box) => <GroupBox key={box.path} box={box} tasks={tasks.get(box.path)} isSelected={box.path === selected} onSelect={onSelect} />)}
        <svg aria-hidden width={width} height={height} className="pointer-events-none absolute inset-0">
          {/* What leaves the picked stage lies on top. */}
          {[...lines].sort((a, b) => Number(isPicked(a)) - Number(isPicked(b))).map((line) => (
            <g key={`${line.from} ${line.to} ${line.isJudged} ${line.points.length}`} className={isPicked(line) ? 'text-foreground' : 'text-muted-foreground/60'}>
              <path d={pathOf(line.points)} className="fill-none stroke-current" strokeWidth={isPicked(line) ? 2 : 1.25} strokeDasharray={line.isJudged ? '5 4' : undefined} />
              <path d={arrowOf(line.points)} className="fill-current" />
            </g>
          ))}
        </svg>
        {boxes.filter(({ kind }) => kind !== 'group').map((box) =>
          box.kind === 'stage' ? <StageBox key={box.path} box={box} tasks={tasks.get(box.path)} isSelected={box.path === selected} onSelect={onSelect} /> : <Pill key={box.path} box={box} tasks={tasks.get(box.path)} />,
        )}
      </div>
    </div>
  )
}

interface BoxProps {
  box: Box
  tasks?: TaskSummary[]
  isSelected: boolean
  onSelect: (path: string) => void
}

const place = ({ x, y, width, height }: Box) => ({ left: x, top: y, width, height })
const FOCUS = 'cursor-pointer outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

function StageBox({ box, tasks, isSelected, onSelect }: BoxProps) {
  const { stage, label, path } = box
  const [approval, ...others] = stage?.approvals ?? []
  return (
    <button type="button" aria-pressed={isSelected} onClick={() => onSelect(path)} style={place(box)} className={cn('absolute flex flex-col justify-center rounded-md border bg-card px-3 text-left text-sm hover:bg-accent', FOCUS, isSelected && 'border-foreground')}>
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium">{label}</span>
        <Here tasks={tasks} />
      </span>
      <span className="truncate text-xs text-muted-foreground">{stage?.worker?.name}</span>
      {approval && (
        <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
          <UserRoundIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{others.length > 0 ? `Asks you ${others.length + 1} things` : 'Asks you'}</span>
        </span>
      )}
    </button>
  )
}

function GroupBox({ box, tasks, isSelected, onSelect }: BoxProps) {
  const { stage, label, path } = box
  return (
    <div style={place(box)} className={cn('absolute rounded-md border bg-background/60', isSelected && 'border-foreground')}>
      <button type="button" aria-pressed={isSelected} onClick={() => onSelect(path)} className={cn('flex h-11 w-full items-baseline justify-between gap-2 rounded-md px-3 pt-3 text-left text-sm hover:underline', FOCUS)}>
        <span className="truncate">
          <span className="font-medium">{label}</span> <span className="text-xs text-muted-foreground">{stage?.group?.parallel ? 'all at the same time' : `led by ${stage?.group?.worker.name}`}
            {stage && stage.approvals.length > 0 && ', asks you'}</span>
        </span>
        <Here tasks={tasks} />
      </button>
    </div>
  )
}

function Pill({ box, tasks }: { box: Box; tasks?: TaskSummary[] }) {
  return (
    <div style={place(box)} className="absolute flex items-center justify-center gap-2 rounded-md border border-dashed bg-background px-2 text-xs text-muted-foreground">
      <span className="truncate">{box.label}</span>
      {tasks && (
        <Link href={tasks.length === 1 ? `/tasks/${tasks[0]!.id}` : '/'} className="hover:underline">
          <Here tasks={tasks} />
        </Link>
      )}
    </div>
  )
}

/** The task at this place, or how many there are, in the color of the one that needs you most. */
function Here({ tasks = [] }: { tasks?: TaskSummary[] }) {
  if (tasks.length === 0) return null
  const tones = tasks.map(({ state }) => stateTone(state))
  const tone = (['destructive', 'human', 'live'] as const).find((each) => tones.includes(each))
  return <span className={cn('shrink-0 text-xs font-medium tabular-nums', (tone && COLORS[tone]) ?? 'text-foreground')}>{tasks.length === 1 ? `Task #${tasks[0]!.id}` : taskCount(tasks.length)}</span>
}
