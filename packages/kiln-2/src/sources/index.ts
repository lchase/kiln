import type { Progress } from '../task.js'
import type { SourcesConfig } from '../config.js'
import { GitHubIssues } from './github.js'
import type { SourceSetup } from './intake.js'

const NEW_TASKS_PER_DAY = 10

/** The sources that are turned on in `config.json`. */
export function createSources({ github }: SourcesConfig = {}): SourceSetup[] {
  if (!github) return []
  const { label, newTasksPerDay = NEW_TASKS_PER_DAY, statusLabels: { started, needsYou, inReview, done } = {} } = github
  const named: [Progress, string | undefined][] = [['started', started], ['needs you', needsYou], ['in review', inReview], ['done', done]]
  const statusLabels = Object.fromEntries(named.filter(([, name]) => name)) as Partial<Record<Progress, string>>
  return [{ source: new GitHubIssues({ label, statusLabels }), newTasksPerDay }]
}
