import type { Progress } from '../task.js'
import type { SourcesConfig } from '../config.js'
import type { Automation } from '../factory/types.js'
import { GitHubApi } from '../github.js'
import { GitHubIssues } from './github.js'
import { pullKeyIn, ReviewRequests } from './reviews.js'
import type { AutomatedSource, IntakeOptions, SourceSetup } from './intake.js'

const NEW_TASKS_PER_DAY = 10

/** The source that `config.json` turns on, and those that the factory's automations can use. */
export function createSources({ github: settings = {} }: SourcesConfig = {}, github = new GitHubApi()): Pick<IntakeOptions, 'sources'> & { automated: AutomatedSource[] } {
  const { label, newTasksPerDay = NEW_TASKS_PER_DAY, statusLabels: { started, needsYou, inReview, done } = {} } = settings
  const named: [Progress, string | undefined][] = [['started', started], ['needs you', needsYou], ['in review', inReview], ['done', done]]
  const statusLabels = Object.fromEntries(named.filter(([, name]) => name)) as Partial<Record<Progress, string>>

  const setupFor = (automation: Automation): SourceSetup => {
    const { labels, repositories: only, newTasksPerDay = NEW_TASKS_PER_DAY } = automation
    const clash = labels.find((name) => Object.values(statusLabels).some((other) => other.toLowerCase() === name.toLowerCase()))
    const mistake = clash && `The label "${clash}" is also in statusLabels in config.json, so Kiln would set off its own work. Use another one.`
    return { source: new GitHubIssues({ label: labels, only, github }), newTasksPerDay, automation, mistake }
  }
  const reviewsFor = (automation: Automation): SourceSetup => {
    const { teams, repositories: only, newTasksPerDay = NEW_TASKS_PER_DAY } = automation
    return { source: new ReviewRequests({ only, teams, github }), newTasksPerDay, automation }
  }
  const reviews = new ReviewRequests({ github })
  return {
    sources: label === undefined ? [] : [{ source: new GitHubIssues({ label, statusLabels, github }), newTasksPerDay }],
    automated: [{
      name: 'github',
      setupsFor: (automations) => automations.filter(({ event }) => event === 'issue_labeled').map(setupFor),
      reporter: new GitHubIssues({ label: [], statusLabels, github }),
    }, {
      name: reviews.name,
      setupsFor: (automations) => automations.filter(({ event }) => event === 'pull_request_review_requested').map(reviewsFor),
      whyOver: (task, signal) => reviews.whyOver(task, signal),
      byLink: { keyIn: (link) => pullKeyIn(link, github.web), read: (key, signal) => reviews.readByHand(key, signal) },
    }],
  }
}
