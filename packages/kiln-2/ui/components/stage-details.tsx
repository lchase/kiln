import type { ReactNode } from 'react'
import type { TaskSummary } from '../../src/task.js'
import type { DrawnRoute, DrawnStage, DrawnWorker, Way } from '../../src/workflow.js'
import { Fold } from '@/components/fold'
import { Markdown } from '@/components/markdown'
import { Badge } from '@/components/ui/badge'
import { Link } from '@/lib/router'
import { listLabel, stateTone, taskLabel } from '@/lib/task-view'
import { findStage, stageLabel, targetLabel } from '@/lib/workflow-view'

const HOW: Record<DrawnRoute['how'], string> = { always: 'Always', rule: 'Fixed rule', foreman: 'Foreman decides', otherwise: 'Otherwise' }

/** Everything about one stage, or about a group. */
export function StageDetails({ way, path, tasks = [] }: { way: Way; path: string; tasks?: TaskSummary[] }) {
  const found = findStage(way.group, path)
  if (!found) return null
  const { stage, group, around } = found
  return (
    <div className="flex min-w-0 flex-col gap-5 text-sm">
      {tasks.length > 0 && (
        <Section title="Here now">
          <ul className="flex flex-col gap-1">
            {tasks.map((task) => (
              <li key={task.id} className="flex items-baseline justify-between gap-2">
                <Link href={`/tasks/${task.id}`} className="min-w-0 truncate underline underline-offset-4">
                  #{task.id} {task.title}
                </Link>
                <Badge variant={stateTone(task.state)}>{taskLabel(task)}</Badge>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Work stage={stage} />
      {stage.approvals.length > 0 && (
        <Section title="Asks you">
          {stage.approvals.map(({ name, question }) => (
            <p key={name}>{question}</p>
          ))}
        </Section>
      )}
      {stage.group && !stage.group.parallel && <Section title="Where it begins"><Routes routes={stage.group.start} label={(route) => targetLabel(route, stage.group!, stageLabel(stage), way.key)} /></Section>}
      {!group.parallel && <Section title="Where it goes next"><Routes routes={stage.routes} label={(route) => targetLabel(route, group, around, way.key)} /></Section>}
      {stage.prompt && (
        <Fold title="What its agents are told">
          <div className="pt-3 pl-6">
            <Markdown text={stage.prompt} />
          </div>
        </Fold>
      )}
    </div>
  )
}

function Work({ stage: { group, worker, lead, skills = [], produces = [], checks = [] } }: { stage: DrawnStage }) {
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {worker && <Fact name="Worker">{workerLabel(worker)}</Fact>}
        {group && <Fact name="Led by">{workerLabel(group.worker)}</Fact>}
        {lead && <Fact name="Starts with">/{lead}</Fact>}
        {skills.length > 0 && <Fact name="Can also use">{listLabel(skills)}</Fact>}
      </dl>
      {group?.parallel && <p>Its {group.stages.length} stages run at the same time: {listLabel(group.stages.map(stageLabel))}.</p>}
      {produces.length > 0 && (
        <Section title="Must hand over">
          {produces.map(({ name, fields }) => (
            <p key={name} className="wrap-anywhere">
              <code className="font-mono">{name}</code>
              {fields.length > 0 && <span className="text-muted-foreground">: {fields.join(', ')}</span>}
            </p>
          ))}
        </Section>
      )}
      {checks.length > 0 && (
        <Section title="Kiln checks itself">
          <ul className="flex list-disc flex-col gap-1 pl-4 wrap-anywhere">
            {checks.map((check) => (
              <li key={check}>{check}</li>
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

function Routes({ routes, label }: { routes: DrawnRoute[]; label: (route: DrawnRoute) => string }) {
  return (
    <ol className="flex flex-col gap-3">
      {routes.map((route, at) => (
        <li key={at} className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{label(route)}</span>
            <span className="text-xs text-muted-foreground">
              {HOW[route.how]}
              {route.maxVisits !== undefined && `, at most ${route.maxVisits === 1 ? 'once' : `${route.maxVisits} times`}`}
            </span>
          </span>
          {route.when && <span>{route.when}</span>}
          {route.rule && <code className="font-mono text-xs wrap-anywhere text-muted-foreground">{route.rule}</code>}
        </li>
      ))}
    </ol>
  )
}

const workerLabel = ({ name, model }: DrawnWorker) => (model ? `${name}, ${model}` : name)

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </>
  )
}
