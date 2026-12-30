import { Ajv2020 } from 'ajv/dist/2020.js'
import { NEW_TESTS, NEW_TESTS_RESULTS } from '../task.js'
import { fieldMismatch, parseCheck, parseField, type Check, type Field, type RawCheck } from './checks.js'
import type { PostSources } from '../posted-review.js'
import type { ReviewSources } from '../review.js'
import { UnusablePathError, type FactoryFiles } from './files.js'
import type { Problem } from './problem.js'
import { isSchema, parseRule, ruleMismatch, type Rule } from './rules.js'
import { checkSchema } from './schemas.js'
import { whyNotLead } from './skills.js'
import type { AnsweredComments, Artifact, Gate, Group, JsonSchema, Route, Skill, Stage, Worker, WorkStage } from './types.js'
import { YamlSource, type Path } from './yaml-source.js'

/** For a stage without a number of its own. */
const MAX_QUESTIONS = 3

/** What `x-kiln` can hold on a stage with a prompt. */
interface StageKeys {
  artifacts?: Record<string, { schema: string }>
  checks?: RawCheck[]
  ticket?: { criteria: string; missing: string }
  skill?: string
  skills?: string[]
  files?: string
  maxQuestions?: number
  runChecks?: boolean
  verdict?: string
  vulnerability?: string
  publishes?: string
  perIssue?: string
  keepsBehavior?: true
  suggests?: string
  repeatChecks?: number
}

const END = 'end'

/** What Kiln records when an approval is answered. A reject ends the task, so no route sees it. */
const GATE_ANSWER = objectOf('answer', ['approve', 'revise'])
/** What Kiln found out about the tests that the task added. A stage's own output with this name wins. */
const NEW_TESTS_SCHEMA = objectOf('result', NEW_TESTS_RESULTS)
/** Why a group was entered, for the rules on its `start`. */
const GROUP_ENTRY = objectOf('reason', ['new', 'changes_requested', 'main_moved'])
const ROUND_ENTRY = objectOf('reason', ['checks_failed'])

/** What the names of a round's visits start with, such as `round#1/fix#1`. */
export const ROUND = 'round'
/** How many rounds one pull request gets, unless the factory says otherwise. */
const MAX_ROUNDS = 4

// These shapes are certain once `factory.yaml` has passed the spec's schema.
type RawEdges = string | { stage: string; when: string; 'x-kiln'?: unknown }[]
interface RawScope {
  worker: string
  start: { to: RawEdges }
  stages: Record<string, RawStage>
}
interface RawStage extends Partial<RawScope> {
  to: RawEdges
  displayName?: string | null
  inputs?: string
  outputs?: string
  prompt?: string | { file: string }
  extends?: unknown
  gates?: Record<string, { when?: string; prompt: string; outputs: string; 'x-kiln'?: unknown }>
  'x-kiln'?: unknown
}

export interface BlueprintResult {
  workflow: Group
  round?: Group
  maxRounds?: number
  comments?: AnsweredComments
  problems: Problem[]
  notYet: Problem[]
  /** Where an `x-kiln` key was expected and read. */
  kilnKeys: Path[]
}

/** Reads the inline blueprint in a `factory.yaml` that already passed the spec's schema. */
export function readBlueprint(source: YamlSource, files: FactoryFiles, workers: Worker[], allSkillsKnown: boolean): BlueprintResult {
  const reader = new BlueprintReader(source, files, workers, allSkillsKnown)
  const blueprint = source.value.blueprint as RawScope
  const workflow = reader.read(blueprint, ['blueprint'], GROUP_ENTRY)
  const { problems, notYet, kilnKeys } = reader
  if (source.value['x-kiln'] === undefined) return { workflow, problems, notYet, kilnKeys }

  const at = ['x-kiln']
  kilnKeys.push(at)
  const mistakes = checkSchema('additions', source, source.value['x-kiln'], at)
  const { round: raw, maxRounds = MAX_ROUNDS, comments: rawComments } = (source.value['x-kiln'] ?? {}) as { round?: RawScope & { extends?: unknown }; maxRounds?: number; comments?: RawComments }
  if (mistakes.length === 0) mistakes.push(...checkSchema('blueprint', source, raw, [...at, ROUND]))
  problems.push(...mistakes)
  if (mistakes.length > 0 || !raw) return { workflow, problems, notYet, kilnKeys }
  if (raw.extends !== undefined) {
    notYet.push(source.problem([...at, ROUND, 'extends'], "Kiln can't use shared blueprints yet"))
    return { workflow, problems, notYet, kilnKeys }
  }
  if (Object.hasOwn(blueprint.stages, ROUND)) problems.push(source.problem(['blueprint', 'stages', ROUND], 'needs another name, because the factory has rounds under x-kiln'))
  const rounds = new BlueprintReader(source, files, workers, allSkillsKnown, reader.outputs)
  const round = rounds.read(raw, [...at, ROUND], ROUND_ENTRY)
  const comments = rawComments && rounds.comments(rawComments, [...at, 'comments'])
  return { workflow, round, maxRounds, comments, problems: [...problems, ...rounds.problems], notYet: [...notYet, ...rounds.notYet], kilnKeys: [...kilnKeys, ...rounds.kilnKeys] }
}

interface RawComments {
  from: string[]
  people?: boolean
  answers: string
}

class BlueprintReader {
  readonly problems: Problem[] = []
  readonly notYet: Problem[] = []
  readonly kilnKeys: Path[] = []
  readonly #stageNames = new Set<string>()
  /** For each worker that leads a group, the workers that lead groups inside it. */
  readonly #leads = new Map<string, Set<string>>()
  /** Every output of the blueprint, by name. */
  readonly outputs = new Map<string, JsonSchema[]>()
  /** Fields of other stages' outputs, which may be read later than the check that names them. */
  readonly #sources: { field: Field; at: Path }[] = []
  /** Whole outputs that an approval shows. */
  readonly #read: { name: string; at: Path }[] = []
  readonly #foreman: string | undefined

  constructor(
    readonly source: YamlSource,
    readonly files: FactoryFiles,
    readonly workers: Worker[],
    /** False when a skill can be missing here because of a mistake that is reported already. */
    readonly allSkillsKnown: boolean,
    /** What is there already when this blueprint starts. Its own outputs win. */
    readonly before: Map<string, JsonSchema[]> = new Map(),
  ) {
    // With two of them, which is a mistake of its own, neither is the one to compare with.
    const foremen = workers.filter(({ role }) => role === 'foreman')
    this.#foreman = foremen.length === 1 ? foremen[0]?.name : undefined
  }

  read(blueprint: RawScope, at: Path, entry: JsonSchema): Group {
    if (this.#foreman !== undefined && !isShared(blueprint.worker) && blueprint.worker !== this.#foreman) {
      this.#problem([...at, 'worker'], `must be the foreman, "${this.#foreman}"`)
    }
    const workflow = this.#group(blueprint, at, true, entry)
    const all = new Map([...this.before, ...this.outputs])
    for (const { field, at } of this.#sources) this.#checkField(field, ['string', 'integer'], all, at, 'no stage')
    for (const { name, at } of this.#read) if (!all.has(name)) this.#problem(at, `no stage produces "${name}"`)
    return workflow
  }

  /** Only after `read`, because a stage of these answers them. */
  comments({ from, people = false, answers }: RawComments, at: Path): AnsweredComments | undefined {
    const path = [...at, 'answers']
    try {
      const field = parseField(answers)
      const parts: [string, string[]][] = [['comment', ['string', 'integer']], ['fixed', ['boolean']], ['reply', ['string']]]
      const isRight = parts.every(([name, types]) => this.#checkField({ ...field, path: [...field.path, name], text: `${answers}.${name}` }, types, this.outputs, path, 'no stage of the round'))
      return isRight ? { from, people, answers: field } : undefined
    } catch (err) {
      this.#problem(path, (err as Error).message)
      return undefined
    }
  }

  #problem(at: Path, message: string): void {
    this.problems.push(this.source.problem(at, message))
  }

  #later(at: Path, message: string): void {
    this.notYet.push(this.source.problem(at, message))
  }

  #group(raw: RawScope, at: Path, isRoot: boolean, entry = GROUP_ENTRY): Group {
    this.#checkWorker(raw.worker, [...at, 'worker'], isRoot)
    const names = Object.keys(raw.stages)

    const parallel = this.#kilnKey<{ parallel?: boolean }>('group', (raw as RawStage)['x-kiln'], at)?.parallel ?? false

    const startAt = [...at, 'start', 'to']
    const start = this.#routes(raw.start.to, startAt, names, false, new Map([['entry', [entry]]]))
    const stages = names.map((name) => this.#stage(name, raw.stages[name]!, [...at, 'stages', name], names, raw.worker, isRoot))

    if (parallel) {
      // Every stage runs, so a route with a condition would be ignored.
      const conditional = [
        ...(typeof raw.start.to === 'string' ? [] : [startAt]),
        ...names.filter((name) => typeof raw.stages[name]?.to !== 'string').map((name) => [...at, 'stages', name, 'to']),
      ]
      for (const path of conditional) this.#problem(path, "can't have conditions, because the group runs all its stages")
      for (const stage of stages) {
        const inside = [...at, 'stages', stage.name]
        if (stage.kind === 'group') this.#later(inside, "Kiln can't run a group inside a parallel group yet")
        if (stage.kind === 'work' && stage.checks.some(({ kind }) => kind === 'changed')) {
          this.#problem([...inside, 'x-kiln', 'checks'], 'can\'t use "changed", because stages in a parallel group only read the task\'s files')
        }
      }
    }
    // A misspelled stage name is already reported, and breaks the path too.
    const spelled = [start, ...stages.map(({ to }) => to)].flat().every(({ to }) => to === END || names.includes(to))
    if (spelled && !reachesEnd(start, stages)) this.#problem(startAt, `no path from here reaches "${END}"`)
    else if (spelled) {
      const loop = endlessLoop(stages)
      if (loop) {
        const to = [...at, 'stages', loop.from, 'to']
        const isList = typeof raw.stages[loop.from]?.to !== 'string'
        this.#problem(isList ? [...to, loop.route] : to, `can go back to "${loop.to}" forever. Give a route in this loop a "maxVisits"`)
      }
    }
    return { worker: raw.worker, start, stages, parallel }
  }

  #stage(name: string, raw: RawStage, at: Path, siblings: string[], leader: string, isTop: boolean): Stage {
    if (this.#stageNames.has(name)) this.#problem(at, 'another group already has a stage with this name')
    this.#stageNames.add(name)

    const gates = Object.entries(raw.gates ?? {}).map(([gate, value]): Gate => {
      if (value.when) this.#later([...at, 'gates', gate, 'when'], "Kiln can't ask for an approval only sometimes yet")
      return { name: gate, when: value.when, prompt: value.prompt, outputs: value.outputs, ...this.#gate(value['x-kiln'], [...at, 'gates', gate]) }
    })
    if (raw.stages) {
      for (const { name: gate, post } of gates) if (post) this.#problem([...at, 'gates', gate, 'x-kiln', 'post'], 'only works on the stage that writes the review, not on a group')
    }
    const base = { name, displayName: raw.displayName ?? undefined, inputs: raw.inputs, outputs: raw.outputs, gates }
    const outputs = new Map(gates.map((gate) => [gate.name, [GATE_ANSWER]]))
    const routes = () => this.#routes(raw.to, [...at, 'to'], siblings, true, outputs, isTop && at[0] === 'blueprint')

    if (raw.extends !== undefined) {
      this.#later([...at, 'extends'], "Kiln can't use shared blueprints yet")
      return { ...base, kind: 'shared', to: routes() }
    }

    if (raw.stages && raw.start && raw.worker !== undefined) {
      this.#checkContainment(leader, raw.worker, [...at, 'worker'])
      const group = this.#group({ ...raw, worker: raw.worker, start: raw.start, stages: raw.stages }, at, false)
      for (const artifact of artifactsIn(group)) addOutput(outputs, artifact)
      return { ...base, kind: 'group', group, to: routes() }
    }

    const worker = raw.worker ?? ''
    this.#checkWorker(worker, [...at, 'worker'], isTop)
    const kiln = this.#kilnKey<StageKeys>('stage', raw['x-kiln'], at)
    const artifacts = this.#artifacts(kiln, at)
    for (const artifact of artifacts) {
      if (outputs.has(artifact.name)) {
        this.#problem([...at, 'x-kiln', 'artifacts', artifact.name], 'an approval in this stage has the same name')
      } else if (artifact.name === 'question') {
        this.#problem([...at, 'x-kiln', 'artifacts', artifact.name], 'needs another name, because an agent asks you something under this one')
      }
      addOutput(outputs, artifact)
      addOutput(this.outputs, artifact)
    }
    const prompt = this.#prompt(raw.prompt, [...at, 'prompt'])
    const ticket = this.#ticket(kiln, artifacts, at)
    const checks = this.#checks(kiln, artifacts, at)
    const { lead, skills } = this.#skills(kiln, worker, at)
    checks.push(...this.#posts(gates, artifacts, at))
    if (ticket) checks.push({ kind: 'quoted', field: ticket.criteria })
    if (kiln?.verdict !== undefined) checks.push(...this.#verdict(kiln.verdict, artifacts, [...at, 'x-kiln', 'verdict']))
    if (kiln?.vulnerability !== undefined) checks.push(...this.#vulnerability(kiln.vulnerability, artifacts, [...at, 'x-kiln', 'vulnerability']))
    if (kiln?.perIssue !== undefined) {
      const own = new Map(artifacts.map(({ name, schema }) => [name, [schema]]))
      for (const [part, type] of [['any', 'boolean'], ['issues.issue', 'string'], ['issues.worth', 'boolean'], ['issues.why', 'string']] as const) {
        this.#checkField({ text: `${kiln.perIssue}.${part}`, output: kiln.perIssue, path: part.split('.') }, [type], own, [...at, 'x-kiln', 'perIssue'])
      }
    }
    if (kiln?.repeatChecks !== undefined && kiln.suggests === undefined) this.#problem([...at, 'x-kiln', 'repeatChecks'], 'only works on a stage with "suggests"')
    if (kiln?.suggests !== undefined) {
      const own = new Map(artifacts.map(({ name, schema }) => [name, [schema]]))
      const parts = [['any', 'boolean'], ['items.id', 'string'], ['items.title', 'string'], ['items.text', 'string'], ...(kiln.repeatChecks === undefined ? [] : [['items.check', 'string'], ['items.test', 'string']])] as [string, string][]
      for (const [part, type] of parts) this.#checkField({ text: `${kiln.suggests}.${part}`, output: kiln.suggests, path: part.split('.') }, [type], own, [...at, 'x-kiln', 'suggests'])
      if (gates.length !== 1) this.#problem([...at, 'x-kiln', 'suggests'], 'needs exactly one approval under "gates", where you tick what becomes a task')
    }
    if (kiln?.keepsBehavior && kiln.runChecks === false) this.#problem([...at, 'x-kiln', 'keepsBehavior'], "needs the repository's checks after this stage, so take out \"runChecks: false\"")
    if (kiln?.publishes !== undefined) {
      const own = new Map(artifacts.map(({ name, schema }) => [name, [schema]]))
      for (const part of ['title', 'text']) this.#checkField({ text: `${kiln.publishes}.${part}`, output: kiln.publishes, path: [part] }, ['string'], own, [...at, 'x-kiln', 'publishes'])
    }
    // What a ticket lacks comes to you as a list, not as one question after the other.
    const maxQuestions = kiln?.maxQuestions ?? (ticket ? 0 : MAX_QUESTIONS)
    return { ...base, kind: 'work', worker, prompt, artifacts, checks, ticket, verdict: kiln?.verdict, vulnerability: kiln?.vulnerability, publishes: kiln?.publishes, perIssue: kiln?.perIssue, keepsBehavior: kiln?.keepsBehavior, suggests: kiln?.suggests, repeatChecks: kiln?.repeatChecks, files: kiln?.files, lead, skills, maxQuestions, skipsChecks: kiln?.runChecks === false || undefined, to: routes() }
  }

  #routes(raw: RawEdges, at: Path, siblings: string[], canEnd: boolean, outputs: Map<string, JsonSchema[]>, leaves = false): Route[] {
    const target = (to: string, path: Path): string => {
      if (to === END && !canEnd) this.#problem(path, `can't go straight to "${END}"`)
      else if (to !== END && !siblings.includes(to)) {
        this.#problem(path, `"${to}" isn't a stage in this group. It has: ${siblings.join(', ')}`)
      }
      return to
    }
    if (typeof raw === 'string') return [{ to: target(raw, at), otherwise: false }]

    let sawJudgment = false
    return raw.map((edge, i): Route => {
      const path = [...at, i]
      const kiln = this.#kilnKey<{ if?: string; maxVisits?: number; otherwise?: true; pullRequest?: false; outcome?: string }>('route', edge['x-kiln'], path)
      const otherwise = kiln?.otherwise ?? false
      if (otherwise && i < raw.length - 1) {
        this.#problem([...path, 'x-kiln', 'otherwise'], 'must be on the last route, or the ones after it are never used')
      }
      if (kiln?.if !== undefined && sawJudgment) {
        this.#problem([...path, 'x-kiln', 'if'], 'must come before the routes the foreman decides, because rules are checked first')
      }
      if (kiln?.if === undefined && !otherwise) {
        sawJudgment = true
      }
      if (kiln?.pullRequest !== undefined && (edge.stage !== END || !leaves)) {
        this.#problem([...path, 'x-kiln', 'pullRequest'], `only works on a route to "${END}" from a stage at the top of the blueprint`)
      }
      if (kiln?.outcome !== undefined && kiln.pullRequest === undefined) {
        this.#problem([...path, 'x-kiln', 'outcome'], 'only works beside "pullRequest: false"')
      }
      return {
        to: target(edge.stage, [...path, 'stage']),
        when: edge.when,
        rule: kiln?.if === undefined ? undefined : this.#rule(kiln.if, [...path, 'x-kiln', 'if'], outputs, canEnd),
        maxVisits: kiln?.maxVisits,
        otherwise,
        pullRequest: kiln?.pullRequest,
        outcome: kiln?.outcome,
      }
    })
  }

  #rule(text: string, at: Path, outputs: Map<string, JsonSchema[]>, canReadTests: boolean): Rule | undefined {
    let rule: Rule
    try {
      rule = parseRule(text)
    } catch (err) {
      this.#problem(at, (err as Error).message)
      return undefined
    }
    const schemas = outputs.get(rule.output) ?? (canReadTests && rule.output === NEW_TESTS ? [NEW_TESTS_SCHEMA] : undefined)
    let problem: string | undefined
    if (!schemas) {
      const known = [...outputs.keys()].join(', ')
      problem = `nothing here produces "${rule.output}". ${known ? `It can use: ${known}` : 'Define it under x-kiln.artifacts'}`
    } else if (schemas.length > 1) {
      problem = `${schemas.length} stages in this group produce "${rule.output}", so the rule can't tell which one is meant`
    } else problem = ruleMismatch(rule, schemas[0]!)
    if (problem) this.#problem(at, problem)
    return rule
  }

  /** A stage that names none of the others can use all that its worker has. */
  #skills(kiln: StageKeys | undefined, worker: string, at: Path): { lead?: Skill; skills: Skill[] } {
    const known = this.workers.find(({ name }) => name === worker)
    if (!known) return { skills: [] }
    const find = (name: string, path: Path): Skill | undefined => {
      const skill = known.skills.find((other) => other.name === name)
      if (!skill && this.allSkillsKnown) {
        const names = known.skills.map((other) => other.name).join(', ')
        this.#problem(path, `"${worker}" has no skill "${name}". ${names ? `It has: ${names}` : `Add skills/${name}/SKILL.md`}`)
      }
      return skill
    }
    const leadAt = [...at, 'x-kiln', 'skill']
    const lead = kiln?.skill === undefined ? undefined : find(kiln.skill, leadAt)
    const why = lead && whyNotLead(this.files, lead)
    if (why) this.#problem(leadAt, why)
    const others = kiln?.skills?.flatMap((name, i) => find(name, [...at, 'x-kiln', 'skills', i]) ?? []) ?? known.skills
    return { lead, skills: others.filter((skill) => skill !== lead) }
  }

  /** The stages that leave all this can come later in the file, so its fields are checked at the end. */
  #gate(raw: unknown, at: Path): Pick<Gate, 'review' | 'post'> {
    const { review, post } = this.#kilnKey<{ review?: ReviewSources; post?: PostSources }>('gate', raw, at) ?? {}
    if (!review) return { post }
    const need = (key: string, list: string, names: string[]) => {
      for (const text of names.length > 0 ? names.map((name) => `${list}.${name}`) : [list]) {
        const path = [...at, 'x-kiln', 'review', key]
        try {
          this.#sources.push({ field: parseField(text), at: path })
        } catch (err) {
          this.#problem(path, (err as Error).message)
        }
      }
    }
    const { criteria, proof, noProof, findings = [], reading } = review
    if (criteria) need('criteria', criteria, ['id', 'text'])
    if (proof) need('proof', proof, ['criterion', 'shows'])
    if (noProof) need('noProof', noProof, [])
    for (const list of findings) need('findings', list, ['file', 'problem'])
    if (reading) this.#read.push({ name: reading, at: [...at, 'x-kiln', 'review', 'reading'] })
    return { review }
  }

  /** What its approvals post has to come from the stage itself, so that its agent can correct what isn't true. */
  #posts(gates: Gate[], artifacts: Artifact[], at: Path): Check[] {
    const own = new Map(artifacts.map(({ name, schema }) => [name, [schema]]))
    return gates.flatMap(({ name: gate, post }): Check[] => {
      if (!post) return []
      const read = (key: keyof PostSources, text: string | undefined, types: string[]): Field | undefined => {
        if (text === undefined) return undefined
        const path = [...at, 'gates', gate, 'x-kiln', 'post', key]
        try {
          const field = parseField(text)
          return this.#checkField(field, types, own, path) ? field : undefined
        } catch (err) {
          this.#problem(path, (err as Error).message)
          return undefined
        }
      }
      read('opening', post.opening, ['string'])
      read('summary', post.summary, ['string'])
      read('comments', `${post.comments}.text`, ['string'])
      read('comments', `${post.comments}.line`, ['integer'])
      const field = read('comments', `${post.comments}.file`, ['string'])
      const checks: Check[] = field ? [{ kind: 'inChange', field, line: 'line' }] : []
      if (post.earlier === undefined) return checks
      read('earlier', `${post.earlier}.fixed`, ['boolean'])
      read('earlier', `${post.earlier}.why`, ['string'])
      const comment = read('earlier', `${post.earlier}.comment`, ['integer'])
      return comment ? [...checks, { kind: 'earlier', field: comment }] : checks
    })
  }

  #ticket(kiln: StageKeys | undefined, artifacts: Artifact[], at: Path): WorkStage['ticket'] {
    if (!kiln?.ticket) return undefined
    const own = new Map(artifacts.map(({ name, schema }) => [name, [schema]]))
    const read = (key: 'criteria' | 'missing', text: string): Field | undefined => {
      const path = [...at, 'x-kiln', 'ticket', key]
      try {
        const field = parseField(text)
        return this.#checkField(field, ['string'], own, path) ? field : undefined
      } catch (err) {
        this.#problem(path, (err as Error).message)
        return undefined
      }
    }
    const [criteria, missing] = [read('criteria', kiln.ticket.criteria), read('missing', kiln.ticket.missing)]
    return criteria && missing && { criteria, missing }
  }

  /** The parts of a verdict have fixed names, so that every factory's looks the same on the page. */
  #verdict(name: string, artifacts: Artifact[], at: Path): Check[] {
    const own = new Map(artifacts.map((artifact) => [artifact.name, [artifact.schema]]))
    const read = (path: string, type: string): Field | undefined => {
      const field = { text: `${name}.${path}`, output: name, path: path.split('.') }
      return this.#checkField(field, [type], own, at) ? field : undefined
    }
    if (!own.has(name)) {
      read('verdict', 'string')
      return []
    }
    for (const path of ['verdict', 'why', ...['name', 'from', 'to', 'notes', 'changes', 'use'].map((part) => `packages.${part}`), 'places.change']) read(path, 'string')
    read('packages.needsAttention', 'boolean')
    const [file, line] = [read('places.file', 'string'), read('places.line', 'integer')]
    return file && line ? [{ kind: 'exists', field: file, line: 'line' }] : []
  }

  #vulnerability(name: string, artifacts: Artifact[], at: Path): Check[] {
    const own = new Map(artifacts.map((artifact) => [artifact.name, [artifact.schema]]))
    const read = (path: string, type: string): Field | undefined => {
      const field = { text: `${name}.${path}`, output: name, path: path.split('.') }
      return this.#checkField(field, [type], own, at) ? field : undefined
    }
    if (!read('affected', 'boolean')) return []
    for (const path of ['why', 'packages.fixedIn', 'places.shows']) read(path, 'string')
    read('fixedBy', 'integer')
    const [installed, versions, file, line] = [read('packages.name', 'string'), read('packages.installed', 'string'), read('places.file', 'string'), read('places.line', 'integer')]
    return [...(installed && versions ? [{ kind: 'installed' as const, field: installed, versions: 'installed' }] : []), ...(file && line ? [{ kind: 'exists' as const, field: file, line: 'line' }] : [])]
  }

  #checks(kiln: StageKeys | undefined, artifacts: Artifact[], at: Path): Check[] {
    const own = new Map(artifacts.map(({ name, schema }) => [name, [schema]]))
    return (kiln?.checks ?? []).flatMap((raw, i) => {
      const path = [...at, 'x-kiln', 'checks', i]
      let check: Check
      try {
        check = parseCheck(raw)
      } catch (err) {
        this.#problem(path, (err as Error).message)
        return []
      }
      const isKnown = this.#checkField(check.field, check.kind === 'every' ? ['string', 'integer'] : ['string'], own, path)
      if (check.kind === 'every' && own.has(check.source.output)) this.#problem(path, `"${check.source.output}" is from this stage itself. "every" needs what another stage produced`)
      else if (check.kind === 'every') this.#sources.push({ field: check.source, at: path })
      if (isKnown && check.kind === 'exists' && check.line !== undefined) {
        const beside = [...check.field.path.slice(0, -1), check.line]
        this.#checkField({ ...check.field, path: beside, text: [check.field.output, ...beside].join('.') }, ['integer'], own, path)
      }
      if (isKnown && check.kind === 'installed') {
        const beside = [...check.field.path.slice(0, -1), check.versions]
        this.#checkField({ ...check.field, path: beside, text: [check.field.output, ...beside].join('.') }, ['string'], own, path)
      }
      if (check.kind === 'handedOver' && !kiln?.files) this.#problem(path, 'needs "files", or the stage hands nothing over')
      return [check]
    })
  }

  #checkField(field: Field, types: string[], outputs: Map<string, JsonSchema[]>, at: Path, who = 'this stage never'): boolean {
    const schemas = outputs.get(field.output) ?? []
    const problem =
      schemas.length === 0
        ? `${who} produces "${field.output}"${outputs.size > 0 ? `. It can use: ${[...outputs.keys()].join(', ')}` : ''}`
        : schemas.length > 1
          ? `${schemas.length} stages produce "${field.output}", so the check can't tell which one is meant`
          : fieldMismatch(field, schemas[0]!, types)
    if (problem) this.#problem(at, problem)
    return !problem
  }

  #artifacts(kiln: StageKeys | undefined, at: Path): Artifact[] {
    const entries = Object.entries(kiln?.artifacts ?? {})
    return entries.flatMap(([name, { schema: file }]) => {
      const schema = this.#artifactSchema(file, [...at, 'x-kiln', 'artifacts', name, 'schema'])
      return schema ? [{ name, file, schema }] : []
    })
  }

  #artifactSchema(file: string, at: Path): JsonSchema | undefined {
    const text = this.#file(file, at)
    if (text === undefined) return undefined
    // JSON is also YAML, and this parser knows which line a mistake is on.
    const source = new YamlSource(file, text)
    if (source.problems.length > 0) {
      this.problems.push(...source.problems)
      return undefined
    }
    try {
      new Ajv2020({ strict: true, strictTypes: false, strictRequired: false }).compile(source.value)
    } catch (err) {
      this.problems.push({ file, message: `isn't a usable JSON Schema: ${(err as Error).message}` })
      return undefined
    }
    if (source.value.type !== 'object' || !isSchema(source.value.properties)) {
      this.problems.push({ file, line: 1, message: 'must describe an object, with "type": "object" and "properties"' })
      return undefined
    }
    return source.value
  }

  #prompt(prompt: RawStage['prompt'], at: Path): string {
    if (typeof prompt !== 'object') return prompt ?? ''
    const text = this.#file(prompt.file, [...at, 'file'])
    if (text?.trim() === '') this.problems.push({ file: prompt.file, message: 'is empty' })
    return text ?? ''
  }

  #file(file: string, at: Path): string | undefined {
    try {
      const text = this.files.read(file)
      if (text === undefined) this.#problem(at, `there is no file "${file}"`)
      return text
    } catch (err) {
      if (!(err instanceof UnusablePathError)) throw err
      this.#problem(at, err.message)
      return undefined
    }
  }

  #checkWorker(name: string, at: Path, isRoot: boolean): void {
    if (isShared(name)) this.#later(at, "Kiln can't use shared workers yet")
    else if (!this.workers.some((worker) => worker.name === name)) {
      this.#problem(at, `there is no worker "${name}". Add workers/${name}/worker.md`)
    } else if (!isRoot && name === this.#foreman) {
      this.#problem(at, "the foreman can't work inside a group. Give the group its own lead")
    }
  }

  #checkContainment(outer: string, inner: string, at: Path): void {
    const contains = (from: string, to: string, visited = new Set<string>()): boolean => {
      if (from === to) return true
      visited.add(from)
      return [...(this.#leads.get(from) ?? [])].some((next) => !visited.has(next) && contains(next, to, visited))
    }
    if (contains(inner, outer)) {
      if (inner !== this.#foreman) this.#problem(at, `"${inner}" can't lead a group inside one that it already leads`)
      return
    }
    this.#leads.set(outer, (this.#leads.get(outer) ?? new Set()).add(inner))
  }

  #kilnKey<T>(kind: 'route' | 'stage' | 'group' | 'gate', value: unknown, at: Path): T | undefined {
    if (value === undefined) return undefined
    const path = [...at, 'x-kiln']
    this.kilnKeys.push(path)
    const problems = checkSchema(kind, this.source, value, path)
    this.problems.push(...problems)
    return problems.length === 0 ? (value as T) : undefined
  }
}

/** A name with a slash, or a reference to another source, points outside this factory. */
export const isShared = (name: unknown): boolean => typeof name !== 'string' || name.includes('/')

function artifactsIn(group: Group): Artifact[] {
  return group.stages.flatMap((stage) =>
    stage.kind === 'work' ? stage.artifacts : stage.kind === 'group' ? artifactsIn(stage.group) : [],
  )
}

function addOutput(outputs: Map<string, JsonSchema[]>, { name, schema }: Artifact): void {
  outputs.set(name, [...(outputs.get(name) ?? []), schema])
}

function reachesEnd(start: Route[], stages: Stage[]): boolean {
  const seen = new Set<string>()
  const queue = start.map(({ to }) => to)
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (name === END) return true
    if (seen.has(name)) continue
    seen.add(name)
    queue.push(...(stages.find((stage) => stage.name === name)?.to.map(({ to }) => to) ?? []))
  }
  return false
}

/** A loop where no route has a limit, by the route that closes it. */
function endlessLoop(stages: Stage[]): { from: string; route: number; to: string } | undefined {
  const done = new Set<string>()
  const follow = (stage: Stage, before: string[]): ReturnType<typeof endlessLoop> => {
    const path = [...before, stage.name]
    for (const [route, { to, maxVisits }] of stage.to.entries()) {
      if (maxVisits !== undefined || done.has(to)) continue
      if (path.includes(to)) return { from: stage.name, route, to }
      const next = stages.find(({ name }) => name === to)
      const found = next && follow(next, path)
      if (found) return found
    }
    done.add(stage.name)
    return undefined
  }
  for (const stage of stages) {
    const found = done.has(stage.name) ? undefined : follow(stage, [])
    if (found) return found
  }
  return undefined
}

function objectOf(field: string, values: readonly string[]): JsonSchema {
  return { type: 'object', required: [field], properties: { [field]: { enum: values } } }
}
