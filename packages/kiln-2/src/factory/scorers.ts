import type { FactoryFiles } from './files.js'
import type { Problem } from './problem.js'
import { checkSchema } from './schemas.js'
import type { Group, Scorer, ScoreLabel, Stage, Worker } from './types.js'
import { splitFrontmatter, YamlSource } from './yaml-source.js'

/** Parts of the spec's scorers that Kiln can't use yet. */
const LATER_KEYS = ['extends', 'runner', 'secrets', 'mcpServers']

interface RawScorer {
  name: string
  description?: string
  stages?: string[]
  workers?: string[]
  labels: ScoreLabel[]
  passingScore: number
  samplingRate?: number
  model?: string
}

export interface ScorersOptions {
  groups: (Group | undefined)[]
  workers: Pick<Worker, 'name'>[]
  /** What `scorerDefaults` in `factory.yaml` says. */
  model?: string
}

/** Reads `scorers/<slug>/scorer.md`: what good work looks like, for an agent that judges finished work by it. */
export function readScorers(files: FactoryFiles, { groups, workers, model }: ScorersOptions, problems: Problem[], notYet: Problem[]): Scorer[] {
  const scorers: Scorer[] = []
  const stages = groups.flatMap((group) => (group ? stagesIn(group) : []))
  for (const { name: slug, isDir } of files.list('scorers')) {
    if (!isDir) {
      problems.push({ file: `scorers/${slug}`, message: 'must be a folder with a scorer.md in it' })
      continue
    }
    if (slug.startsWith('@')) {
      files.readAll(`scorers/${slug}`)
      notYet.push({ file: `scorers/${slug}/`, message: "Kiln can't use shared scorers yet" })
      continue
    }
    const file = `scorers/${slug}/scorer.md`
    const text = files.read(file)
    if (text === undefined) {
      problems.push({ file, message: 'is missing' })
      continue
    }
    const parts = splitFrontmatter(text)
    if (!parts) {
      problems.push({ file, line: 1, message: 'must start with a block of settings between two "---" lines' })
      continue
    }
    const source = new YamlSource(file, parts.frontmatter)
    const mistakes = source.problems.length > 0 ? source.problems : checkSchema('scorer', source)
    problems.push(...mistakes)
    if (mistakes.length > 0) continue
    const later = LATER_KEYS.filter((key) => source.value[key] !== undefined && source.value[key] !== null)
    notYet.push(...later.map((key) => source.problem([key], "Kiln can't use this part of the spec yet")))
    // One that is taken from elsewhere can leave out what the rest needs.
    if (later.includes('extends')) continue

    const raw = source.value as unknown as RawScorer
    if (parts.body === '') problems.push({ file, message: 'needs a text below its settings that says what good work looks like' })
    if (scorers.some(({ name }) => name === raw.name)) problems.push(source.problem(['name'], `there is another scorer called "${raw.name}"`))
    const twice = raw.labels.findIndex(({ value }, index) => raw.labels.findIndex((other) => other.value === value) < index)
    if (twice !== -1) problems.push(source.problem(['labels', twice, 'value'], `"${raw.labels[twice]!.value}" is there twice`))
    if (!raw.labels.some(({ score }) => score >= raw.passingScore) || !raw.labels.some(({ score }) => score < raw.passingScore)) {
      problems.push(source.problem(['labels'], 'needs one with a score of at least "passingScore" and one with a lower score, or every result would count the same'))
    }
    raw.workers?.forEach((worker, index) => {
      if (worker.includes('/')) notYet.push(source.problem(['workers', index], "Kiln can't use shared workers yet"))
      else if (!workers.some(({ name }) => name === worker)) problems.push(source.problem(['workers', index], `there is no worker "${worker}"`))
    })
    if (stages.length > 0) {
      raw.stages?.forEach((wanted, index) => {
        const found = stages.filter(({ name }) => name === wanted)
        if (found.length === 0) problems.push(source.problem(['stages', index], `there is no stage "${wanted}"`))
        else if (!found.some(({ kind }) => kind !== 'group')) problems.push(source.problem(['stages', index], `"${wanted}" is made of other stages. Name those instead`))
      })
    }
    scorers.push({
      name: raw.name,
      description: raw.description,
      stages: raw.stages,
      workers: raw.workers,
      labels: raw.labels.map(({ value, score, description }) => ({ value, score, ...(description ? { description } : {}) })),
      passingScore: raw.passingScore,
      samplingRate: raw.samplingRate ?? 100,
      model: raw.model ?? model,
      rubric: parts.body,
    })
  }
  return scorers
}

const stagesIn = ({ stages }: Group): Stage[] => stages.flatMap((stage) => (stage.kind === 'group' ? [stage, ...stagesIn(stage.group)] : [stage]))
