import { formatProblem } from './problem.js'
import type { Factory, Group, Route, WorkStage } from './types.js'

/** A factory as text: its workers, its stages, and where each stage can go next. */
export function describeFactory(factory: Factory): string {
  const lines = [`${factory.name} (version ${factory.version})`, '', 'Workers']
  for (const { name, role, model } of factory.workers) lines.push(`  ${name}: ${role}${model ? `, ${model}` : ''}`)

  lines.push('', 'Repositories')
  for (const { owner, name, checkpoint, allow, setup, checks } of factory.repositories) {
    lines.push(`  ${owner}/${name}`)
    if (checkpoint) lines.push(`    starts from ${checkpoint}`)
    if (allow?.length) lines.push(`    can reach ${allow.join(', ')}`)
    if (setup) lines.push(`    set up with: ${setup.join('; ')}`)
    lines.push(checks ? `    checked with: ${checks.join('; ')}` : '    unchecked: it names no commands under x-kiln.checks')
  }

  if (factory.workflow) lines.push('', 'Stages', ...describeGroup(factory.workflow, '  '))
  if (factory.round) lines.push('', `A round on the open pull request, at most ${factory.maxRounds} for each`, ...describeGroup(factory.round, '  '))
  if (factory.comments) lines.push('', `Comments on the pull request that Kiln answers: those of ${factory.comments.from.join(', ')}${factory.comments.people ? ', and of people once you agree' : ''}`)
  if (factory.automations.length > 0) lines.push('', 'Work that Kiln finds by itself')
  for (const { name, enabled, event, stage, labels, teams, authors, trustedBots, sameRule, repositories, schedule } of factory.automations) {
    const where = repositories ? ` in ${repositories.join(', ')}` : ''
    const what = schedule ? `at set times, ${schedule.cron} (${schedule.timeZone})` : event === 'issue_labeled' ? `issues labeled ${labels.join(' or ')}${trustedBots ? `, also those by ${trustedBots.join(' and ')}` : ''}${sameRule ? `, up to ${sameRule} of the same Sonar rule at once` : ''}` : event === 'pull_request_opened' ? `dependency updates by ${authors?.join(' or ')}` : `pull requests that ask for your review${teams ? `, or that of ${teams.join(' or ')}` : ''}`
    lines.push(`  ${name}${enabled ? '' : ' (turned off)'}: ${what}${where}, ${event === 'pull_request_opened' ? `to run the checks on them${stage ? `, then from the stage ${stage}` : ''}` : `from ${stage ? `the stage ${stage}` : 'the start'}`}`)
  }
  if (factory.scorers.length > 0) lines.push('', 'What finished work is scored by')
  for (const { name, stages, workers, samplingRate, model } of factory.scorers) {
    lines.push(`  ${name}: ${stages ? `the work of ${stages.join(' and ')}` : workers ? `all work by ${workers.join(' and ')}` : 'whole tasks'}, ${samplingRate}% of it${model ? `, ${model}` : ''}`)
  }
  if (factory.notYet.length > 0) {
    lines.push('', "Kiln can't run this factory yet, because it uses:")
    lines.push(...factory.notYet.map((problem) => `  ${formatProblem(problem)}`))
  }
  return lines.join('\n')
}

function describeGroup(group: Group, indent: string): string[] {
  return [
    ...describeRoutes('start', group.start, indent),
    ...group.stages.flatMap((stage) => {
      const details =
        stage.kind === 'work'
          ? [stage.worker, ...skillsOf(stage), ...stage.artifacts.map(({ name }) => `produces ${name}`)]
          : stage.kind === 'group'
            ? [`led by ${stage.group.worker}`, ...(stage.group.parallel ? ['all at once'] : [])]
            : ['shared blueprint']
      details.push(...stage.gates.map(({ name, review }) => `asks for approval${review ? ' of finished work' : ''}: ${name}`))
      return [
        ...describeRoutes(`${stage.name} (${details.join(', ')})`, stage.to, indent),
        ...(stage.kind === 'group' ? describeGroup(stage.group, `${indent}  `) : []),
      ]
    }),
  ]
}

function skillsOf({ lead, skills }: WorkStage): string[] {
  const names = skills.map(({ name }) => name).join(' and ')
  return [...(lead ? [`starts with /${lead.name}`] : []), ...(names ? [`can use ${names}`] : [])]
}

function describeRoutes(from: string, routes: Route[], indent: string): string[] {
  const [first] = routes
  if (routes.length === 1 && first?.when === undefined) return [`${indent}${from} -> ${first?.to}`]
  return [
    `${indent}${from}`,
    ...routes.map((route) => {
      const why = route.rule ? `if ${route.rule.text}` : route.otherwise ? 'otherwise' : `foreman decides: ${route.when}`
      return `${indent}  -> ${route.to}${route.pullRequest === false ? `, without a pull request${route.outcome ? `: ${route.outcome}` : ''}` : ''} (${why}${route.maxVisits ? `, at most ${route.maxVisits} times` : ''})`
    }),
  ]
}
