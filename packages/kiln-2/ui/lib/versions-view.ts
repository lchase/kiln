// How the pages about factory versions read. No React in here, so tests can call it directly.
import type { FactoryChange } from '../../src/factory/changes.js'
import type { FactoryVersion } from '../../src/factory-versions.js'
import { counts, resultsOf, type FinishedTask, type Results } from '../../src/results.js'
import type { Series } from '@/components/chart'
import { changes as changesLabel, dayLabel, oneDecimal } from '@/lib/results-view'
import { costLabel, waitLabel } from '@/lib/task-view'

/** What the page shows as one version. */
export interface VersionRow {
  /** Its newest version. */
  key: string
  title: string
  /** Oldest first. More than one when they differ only in their repositories. */
  versions: FactoryVersion[]
  since?: string
  isCurrent: boolean
  unfinished: number
  /** The version before its first one, and what is different since. */
  before?: string
  changes?: FactoryChange[]
  /** Those that have ended. */
  tasks: FinishedTask[]
}

/** The newest first. `apart` keeps versions apart that differ only in their repositories. */
export function rowsOf(versions: FactoryVersion[], tasks: FinishedTask[], apart = false): VersionRow[] {
  const groups = new Map<string, FactoryVersion[]>()
  for (const version of versions) {
    const key = apart ? version.version : version.workings
    groups.set(key, [...(groups.get(key) ?? []), version])
  }
  return [...groups.values()]
    .map((group): VersionRow => {
      const [first, last] = [group[0]!, group.at(-1)!]
      const own = new Set(group.map(({ version }) => version))
      return {
        key: last.version,
        title: titleOf(group),
        versions: group,
        since: first.since,
        isCurrent: group.some(({ isCurrent }) => isCurrent),
        unfinished: group.reduce((sum, { unfinished }) => sum + unfinished, 0),
        before: first.before,
        changes: first.changes,
        tasks: tasks.filter((task) => task.factoryVersion !== undefined && own.has(task.factoryVersion) && counts(task)),
      }
    })
    .reverse()
}

/** As short as git has it. */
export const codeOf = (version: string) => version.slice(0, 7)

const titleOf = (versions: FactoryVersion[]) => versions.findLast(({ name }) => name !== undefined)?.name ?? codeOf(versions.at(-1)!.version)

/** The title of the row that this version is in. */
export const rowWith = (rows: VersionRow[], version: string | undefined) => rows.find(({ versions }) => versions.some((other) => other.version === version))

/** One number of a version, with how many tasks it is made of. */
export interface VersionNumber {
  value: string
  count: string
  usual: number
  notable: number
  about?: string
}

export interface VersionMeasure {
  id: string
  name: string
  about: string
  names: Record<Series, string>
  /** Undefined when no task says anything about it. */
  of: (results: Results) => VersionNumber | undefined
}

const mergedLabel = (count: number) => `${count} merged`

export const VERSION_MEASURES: VersionMeasure[] = [
  {
    id: 'cost',
    name: 'Cost of a merged change',
    about: 'What all changes cost together, divided by those that were merged.',
    names: { usual: 'Went into merged ones', notable: 'Went into work that came to nothing' },
    of: ({ perMerged, merged, usage, lostUsage }) => {
      if (!perMerged) return undefined
      const amount = usage.usd === undefined ? 'tokens' : 'usd'
      const lost = (lostUsage[amount] ?? 0) / merged.length
      return { value: costLabel(perMerged), count: mergedLabel(merged.length), usual: Math.max(0, (perMerged[amount] ?? 0) - lost), notable: lost }
    },
  },
  {
    id: 'merged',
    name: 'Merged',
    about: 'How many of the changes that ended were merged.',
    names: { usual: 'Merged', notable: 'Came to nothing' },
    of: ({ merged, lost, changes }) => (changes.length === 0 ? undefined : { value: `${Math.round((merged.length / changes.length) * 100)}%`, count: `${merged.length} of ${changes.length}`, usual: merged.length / changes.length, notable: lost.length / changes.length }),
  },
  {
    id: 'steps',
    name: 'You stepped in',
    about: 'How often you did something for a change, on average.',
    names: { usual: 'Approvals', notable: 'Answers, help and work sent back' },
    of: ({ stepsPerChange, changes }) => {
      if (stepsPerChange === undefined) return undefined
      const approvals = changes.reduce((sum, { record }) => sum + record.steppedIn.approvals, 0) / changes.length
      return { value: `${oneDecimal(stepsPerChange)} per change`, count: changesLabel(changes.length), usual: approvals, notable: stepsPerChange - approvals }
    },
  },
  {
    id: 'time',
    name: 'From ticket to merge',
    about: 'Half of the merged changes took longer than this.',
    names: { usual: 'Agents, checks and others', notable: 'Waited for you' },
    of: ({ timeToMerge, merged }) => timeToMerge && { value: waitLabel(timeToMerge.totalMs), count: mergedLabel(merged.length), usual: timeToMerge.totalMs - timeToMerge.yourMs, notable: timeToMerge.yourMs, about: `Waited for you for ${waitLabel(timeToMerge.yourMs)}` },
  },
  {
    id: 'undone',
    name: 'Undone later',
    about: 'Merged changes that were reverted within 30 days, or mostly rewritten by then. The newest ones can still be.',
    names: { usual: 'There, as far as Kiln knows', notable: 'Undone' },
    of: ({ undone, merged }) => (merged.length === 0 ? undefined : { value: `${Math.round((undone.length / merged.length) * 100)}%`, count: `${undone.length} of ${merged.length}`, usual: 1 - undone.length / merged.length, notable: undone.length / merged.length }),
  },
]

export const numbersOf = (tasks: FinishedTask[]) => {
  const results = resultsOf(tasks)
  return new Map(VERSION_MEASURES.map(({ id, of }) => [id, of(results)]))
}

/** A model or Claude Code in one of its versions, as tasks ran with it. */
interface Used {
  id: string
  tasks: number
  since: Date
}

/** What got a newer version while the factory stayed the same, because that can change the results too. */
export function newerTools(tasks: FinishedTask[]): string[] {
  const sorted = tasks.toSorted((a, b) => a.record.endedAt.localeCompare(b.record.endedAt))
  const used = (idsOf: (task: FinishedTask) => string[]) => {
    const all = new Map<string, Used>()
    for (const task of sorted) {
      for (const id of new Set(idsOf(task))) all.set(id, { id, tasks: (all.get(id)?.tasks ?? 0) + 1, since: all.get(id)?.since ?? new Date(task.record.endedAt) })
    }
    return [...all.values()]
  }
  const families = new Map<string, Used[]>()
  for (const model of used(({ record }) => record.ranWith.models)) families.set(familyOf(model.id), [...(families.get(familyOf(model.id)) ?? []), model])
  const groups: [string, Used[]][] = [['Claude Code', used(({ record }) => record.ranWith.claudeCode)], ...[...families.values()].map((models): [string, Used[]] => ['Model', models])]
  return groups.filter(([, versions]) => versions.length > 1).map(([what, versions]) => `${what}: ${usedLabel(versions)}`)
}

/** How many versions of one tool are named. */
const MOST_NAMED = 3

function usedLabel(versions: Used[]): string {
  const shown = versions.slice(-MOST_NAMED)
  const words = shown.map(({ id, tasks, since }, index) => `${id} for ${tasksLabel(tasks)}${versions.length === shown.length && index === 0 ? '' : ` since ${dayLabel(since)}`}`)
  const earlier = versions.length - shown.length
  return `${earlier > 0 ? `${earlier} older ${earlier === 1 ? 'version' : 'versions'}, then ` : ''}${words.join(', ')}`
}

/** The same for each version of a model, such as `claude-opus`. */
const familyOf = (model: string) => model.replace(/-?\d[\d.]*/g, '')

export const tasksLabel = (count: number) => (count === 1 ? '1 task' : `${count} tasks`)

/** What the tasks ran with, the most used first. */
export function ranWithLabel(tasks: FinishedTask[], what: 'models' | 'claudeCode' | 'kiln'): string {
  const all = new Map<string, number>()
  for (const { record } of tasks) for (const id of new Set(record.ranWith[what])) all.set(id, (all.get(id) ?? 0) + 1)
  return [...all].sort(([, a], [, b]) => b - a).map(([id]) => id).join(', ') || '–'
}
