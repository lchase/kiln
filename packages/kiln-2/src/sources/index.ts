import type { SourcesConfig } from '../config.js'
import { GitHubIssues } from './github.js'
import type { SourceSetup } from './intake.js'

const NEW_TASKS_PER_DAY = 10

/** The sources that are turned on in `config.json`. */
export function createSources({ github }: SourcesConfig = {}): SourceSetup[] {
  return github ? [{ source: new GitHubIssues({ label: github.label }), newTasksPerDay: github.newTasksPerDay ?? NEW_TASKS_PER_DAY }] : []
}
