import type { Progress } from '../task.js'
import type { SourcesConfig } from '../config.js'
import type { Automation } from '../factory/types.js'
import { GitHubApi } from '../github.js'
import { type BotIssues, GitHubIssues } from './github.js'
import { pullKeyIn, ReviewRequests } from './reviews.js'
import { DependencyUpdates } from './updates.js'
import { NEW_TASKS_PER_DAY } from './source.js'
import type { AutomatedSource, IntakeOptions, SourceSetup } from './intake.js'

/** The source that `config.json` turns on, and those that the factory's automations can use. */
export function createSources({ github: settings = {} }: SourcesConfig = {}, github = new GitHubApi()): Pick<IntakeOptions, 'sources'> & { automated: AutomatedSource[] } {
  const { label, startPlansUpTo, newTasksPerDay = NEW_TASKS_PER_DAY, statusLabels: { started, needsYou, inReview, done } = {} } = settings
  const named: [Progress, string | undefined][] = [['started', started], ['needs you', needsYou], ['in review', inReview], ['done', done]]
  const statusLabels = Object.fromEntries(named.filter(([, name]) => name)) as Partial<Record<Progress, string>>

  const setupFor = (automation: Automation, all: Automation[]): SourceSetup => {
    const { labels, trustedBots, repositories: only, newTasksPerDay = NEW_TASKS_PER_DAY } = automation
    const clash = labels.find((name) => Object.values(statusLabels).some((other) => other.toLowerCase() === name.toLowerCase()))
    const mistake = clash && `The label "${clash}" is also in statusLabels in config.json, so Kiln would set off its own work. Use another one.`
    const leftTo = all.filter((other) => other !== automation && other.enabled && other.trustedBots).map(({ trustedBots, labels, repositories }): BotIssues => ({ trustedBots, labels, repositories }))
    return { source: new GitHubIssues({ label: labels, only, trustedBots, leftTo, github }), newTasksPerDay, startPlansUpTo, automation, leftTo, mistake }
  }
  const reviewsFor = (automation: Automation): SourceSetup => {
    const { teams, repositories: only, newTasksPerDay = NEW_TASKS_PER_DAY } = automation
    return { source: new ReviewRequests({ only, teams, github }), newTasksPerDay, automation }
  }
  const updatesFor = (automation: Automation): SourceSetup => {
    const { authors = [], repositories: only, newTasksPerDay = NEW_TASKS_PER_DAY } = automation
    return { source: new DependencyUpdates({ only, authors, github }), newTasksPerDay, automation }
  }
  const reviews = new ReviewRequests({ github })
  const updates = new DependencyUpdates({ authors: [], github })
  return {
    sources: label === undefined ? [] : [{ source: new GitHubIssues({ label, statusLabels, github }), newTasksPerDay, startPlansUpTo }],
    automated: [{
      name: 'github',
      setupsFor: (automations) => automations.filter(({ event }) => event === 'issue_labeled').map((automation, _, all) => setupFor(automation, all)),
      reporter: new GitHubIssues({ label: [], statusLabels, github }),
    }, {
      name: reviews.name,
      setupsFor: (automations) => automations.filter(({ event }) => event === 'pull_request_review_requested').map(reviewsFor),
      whyOver: (task, signal) => reviews.whyOver(task, signal),
      byLink: { keyIn: (link) => pullKeyIn(link, github.web), read: (key, signal) => reviews.readByHand(key, signal) },
    }, {
      name: updates.name,
      setupsFor: (automations) => automations.filter(({ event }) => event === 'pull_request_opened').map(updatesFor),
      whyOver: ({ dedupeKey }, signal) => updates.whyOver(dedupeKey.slice(updates.name.length + 1), signal),
    }],
  }
}
