// What an approval of finished work is judged by. The page and the server both use it, so it imports only types.
import type { HistoryEntry, StageSummary, TaskDetails } from './task.js'

/** Where a factory's stages leave what the review screen shows, as fields such as `ticket.criteria`. */
export interface ReviewSources {
  /** The acceptance criteria, each with `id` and `text`. */
  criteria?: string
  /** What shows that they are met, each with `criterion` and `shows`, and maybe `status`, `files`, `how` and `caveat`. */
  proof?: string
  /** Why there is no proof, when a rule left it out. */
  noProof?: string
  /** What reviews found, each with `file` and `problem`, and maybe `line`, `severity`, `lens` and `fix`. */
  findings?: string[]
  /** The output that says how the ticket was read. */
  reading?: string
}

export interface Criterion {
  id: string
  text: string
  status: 'proven' | 'failed' | 'unproven'
  /** What the files show, or why there is no proof. */
  shows: string
  files: string[]
  /** How it was shown, such as `test` or `browser`, when the proof says. */
  how?: string
  /** What to keep in mind although it is shown, when the proof says. */
  caveat?: string
}

export interface Finding {
  /** The same for the same problem in a later round. */
  key: string
  visit: string
  /** False when the newest review no longer has it. */
  isOpen: boolean
  file: string
  line?: number
  problem: string
  severity?: string
  lens?: string
  fix?: string
}

export interface Review {
  criteria: Criterion[]
  /** The visit whose files the criteria name. */
  proofVisit?: string
  findings: Finding[]
  /** The code changed after the newest review of it. */
  isReviewOld: boolean
  reading?: { visit: string; name: string; value: unknown }
  /** Approving needs a reason, because of these criteria. */
  unproven: Criterion[]
}

type Finished = Extract<HistoryEntry, { type: 'visit.finished' }>
type Item = Record<string, unknown>

/** All stages that a task can go through, with those of a round on its pull request. */
export const allStages = ({ stages, round }: Pick<TaskDetails, 'stages' | 'round'>): StageSummary[] => (round ? [...stages, round] : stages)

/** The sources for one approval, by its place in the workflow, or the first there are. */
export function sourcesFor(stages: StageSummary[], approval?: string): ReviewSources | undefined {
  const place = approval?.replaceAll(/#\d+/g, '')
  const find = (inside: StageSummary[], prefix: string): ReviewSources | undefined => {
    for (const stage of inside) {
      const path = `${prefix}${stage.name}`
      const gate = stage.approvals.find(({ name, review }) => review && (place === undefined || place === `${path}/${name}`))
      const found = gate?.review ?? find(stage.stages ?? [], `${path}/`)
      if (found) return found
    }
    return undefined
  }
  return find(stages, '')
}

export function reviewOf(history: HistoryEntry[], sources: ReviewSources): Review {
  const visits = history.filter((entry): entry is Finished => entry.type === 'visit.finished')
  const lastChange = visits.findLast(({ commit }) => commit !== undefined)?.position ?? 0
  const from = (field: string) => visits.filter(({ output }) => Object.hasOwn(output, field.split('.')[0]!))
  const newest = (field?: string) => (field === undefined ? undefined : from(field).at(-1))

  const shown = newest(sources.proof)
  // Proof of what the code was before says nothing about what it is now.
  const isProofOld = shown !== undefined && shown.position < lastChange
  const skipped = newest(sources.noProof)
  const whySkipped = skipped && skipped.position >= lastChange && (!shown || isProofOld) ? textAt(skipped, sources.noProof!) : undefined
  const entries = shown ? itemsAt(shown, sources.proof!) : []
  const wanted = newest(sources.criteria)
  const criteria = (wanted ? itemsAt(wanted, sources.criteria!) : []).map((item): Criterion => {
    const { id, text } = { id: String(item.id), text: String(item.text) }
    if (whySkipped !== undefined) return { id, text, status: 'unproven', shows: whySkipped, files: [] }
    const proof = entries.find(({ criterion }) => criterion === item.id)
    if (!proof) return { id, text, status: 'unproven', shows: shown ? 'The proof leaves it out.' : 'No stage has shown it.', files: [] }
    const files = Array.isArray(proof.files) ? proof.files.map(String) : []
    const more = Object.fromEntries((['how', 'caveat'] as const).flatMap((name) => (typeof proof[name] === 'string' && proof[name] !== '' ? [[name, proof[name]]] : []))) as Pick<Criterion, 'how' | 'caveat'>
    if (isProofOld) return { id, text, status: 'unproven', shows: `The code changed after this was shown: ${String(proof.shows)}`, files, ...more }
    return { id, text, status: proof.status === undefined || proof.status === 'proven' ? 'proven' : proof.status === 'failed' ? 'failed' : 'unproven', shows: String(proof.shows), files, ...more }
  })

  const findings = (sources.findings ?? []).flatMap((field) => findingsAt(from(field), field))
  const read = newest(sources.reading)
  return {
    criteria,
    proofVisit: shown?.visit,
    findings: [...findings.filter(({ isOpen }) => isOpen), ...findings.filter(({ isOpen }) => !isOpen)],
    isReviewOld: (sources.findings ?? []).some((field) => (newest(field)?.position ?? lastChange) < lastChange),
    reading: read && { visit: read.visit, name: sources.reading!, value: read.output[sources.reading!] },
    // A fixed rule left the proof out, and said why.
    unproven: whySkipped === undefined ? criteria.filter(({ status }) => status !== 'proven') : [],
  }
}

/** What the newest visit found, then what only earlier ones did. */
function findingsAt(visits: Finished[], field: string): Finding[] {
  const found = new Map<string, Finding>()
  for (const visit of visits.toReversed()) {
    for (const item of itemsAt(visit, field)) {
      const [file, problem] = [String(item.file), String(item.problem)]
      const key = `${field} ${file} ${problem.replace(/\s+/g, ' ').toLowerCase()}`
      if (found.has(key)) continue
      const text = (name: string) => (typeof item[name] === 'string' ? item[name] : undefined)
      found.set(key, {
        key, visit: visit.visit, isOpen: visit === visits.at(-1), file, problem,
        line: typeof item.line === 'number' ? item.line : undefined, severity: text('severity'), lens: text('lens'), fix: text('fix'),
      })
    }
  }
  return [...found.values()].sort((a, b) => (a.severity ?? '').localeCompare(b.severity ?? ''))
}

function valueAt({ output }: Finished, field: string): unknown {
  return field.split('.').reduce<unknown>((value, name) => (typeof value === 'object' && value !== null ? (value as Item)[name] : undefined), output)
}

function itemsAt(visit: Finished, field: string): Item[] {
  const value = valueAt(visit, field)
  return Array.isArray(value) ? value.filter((item): item is Item => typeof item === 'object' && item !== null) : []
}

const textAt = (visit: Finished, field: string) => String(valueAt(visit, field) ?? '')
