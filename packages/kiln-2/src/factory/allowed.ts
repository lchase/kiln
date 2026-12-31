// What a suggested change to a factory may touch, whatever an agent was told.
import { changesBetween, type SavedFactory } from './changes.js'
import type { Factory, Group, Stage } from './types.js'
import { splitFrontmatter } from './yaml-source.js'

/** The names that Claude Code knows for the newest of each. */
const MODELS = ['haiku', 'sonnet', 'opus']
const FACTORY = 'factory.yaml'

/**
 * Why Kiln doesn't take `after` as a suggestion for `before`. Empty when all that is different are the prompts of stages, the
 * instructions and models of workers, and the texts of the factory's own skills. It compares what Kiln understood of both, so
 * it makes no difference in which file something stands.
 */
export function whyNotAllowed(before: SavedFactory, after: SavedFactory): string[] {
  const names = [...new Set([...before.files.keys(), ...after.files.keys()])]
  const changed = names.filter((name) => !before.files.get(name)?.equals(after.files.get(name) ?? Buffer.alloc(0)) || !after.files.has(name))
  if (changed.length === 0) return ['It changes nothing.']
  const known = new Set([...MODELS, ...before.factory.workers.flatMap(({ model }) => model ?? [])])
  return [
    ...otherChanges(before.factory, after.factory).map((text) => `It may not change this: ${text}.`),
    ...changed.flatMap((name) => whyNotFile(name, before.files.get(name)?.toString('utf8'), after.files.get(name)?.toString('utf8'), before.factory)),
    ...after.factory.workers.flatMap(({ name, model }) => (model === undefined || known.has(model) ? [] : [`It may not give the worker ${name} the model "${model}". It can have: ${[...known].join(', ')}.`])),
  ]
}

/** Everything that is different apart from prompts, instructions and models, in words. */
function otherChanges(before: Factory, after: Factory): string[] {
  const [was, is] = [withoutTexts(before), withoutTexts(after)]
  if (JSON.stringify(was) === JSON.stringify(is)) return []
  const none = new Map<string, Buffer>()
  const found = changesBetween({ factory: { ...was, version: 'before' }, files: none }, { factory: { ...is, version: 'after' }, files: none }).map(({ text }) => text)
  return found.some((text) => !text.startsWith('Nothing that Kiln uses')) ? found : [`something in ${FACTORY} that is no prompt and no model`]
}

function withoutTexts({ workers, workflow, round, notYet, ...rest }: Factory): Factory {
  return {
    ...rest,
    version: '',
    workers: workers.map(({ model: _, ...worker }) => ({ ...worker, prompt: '' })),
    ...(workflow ? { workflow: groupWithoutTexts(workflow) } : {}),
    ...(round ? { round: groupWithoutTexts(round) } : {}),
    // Its lines move when a text above gets longer.
    notYet: notYet.map(({ file, message }) => ({ file, message })),
  }
}

const groupWithoutTexts = (group: Group): Group => ({ ...group, stages: group.stages.map(stageWithoutTexts) })
function stageWithoutTexts(stage: Stage): Stage {
  if (stage.kind === 'group') return { ...stage, group: groupWithoutTexts(stage.group) }
  return stage.kind === 'work' ? { ...stage, prompt: '' } : stage
}

/** Skills are only known by their names, so their files need rules of their own. */
function whyNotFile(name: string, was: string | undefined, is: string | undefined, { workers }: Factory): string[] {
  if (name.startsWith('.')) return [`${name} comes from another repository, so it can't be changed here. Change the prompt of the stage that uses it.`]
  if (!workers.some(({ skills }) => skills.some(({ dir }) => name.startsWith(`${dir}/`)))) return name === FACTORY || name.endsWith('.md') ? [] : [`It may not change ${name}.`]
  if (!name.endsWith('.md')) return [`It may not change ${name}. Of a skill, only its texts.`]
  if (is === undefined) return [`It may not delete ${name}.`]
  // The settings at the top say which tools a skill gets, for example.
  return name.endsWith('/SKILL.md') && splitFrontmatter(was ?? '')?.frontmatter !== splitFrontmatter(is)?.frontmatter ? [`It may not change the settings at the top of ${name}.`] : []
}

/** Which of these words a new line has. A rule for all tasks names none of them. */
export function namedIn(before: SavedFactory, after: SavedFactory, words: string[]): string[] {
  const added = [...after.files].flatMap(([name, content]) => {
    const old = new Set((before.files.get(name)?.toString('utf8') ?? '').split('\n'))
    return content.toString('utf8').split('\n').filter((line) => !old.has(line))
  })
  const text = added.join('\n').toLowerCase()
  return [...new Set(words)].filter((word) => new RegExp(`(?<![\\w])${word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(text))
}

/** The stages at whose work an agent looks when it does what the changed texts say, by their places, such as `delivery/review`. */
export function changedStages(before: Factory, after: Factory): string[] {
  const instructions = (factory: Factory) => {
    const all = new Map<string, string>()
    const walk = (group: Group | undefined, at: string) => {
      for (const stage of group?.stages ?? []) {
        if (stage.kind === 'group') walk(stage.group, `${at}${stage.name}/`)
        if (stage.kind !== 'work') continue
        const { model, prompt } = factory.workers.find(({ name }) => name === stage.worker) ?? {}
        all.set(at + stage.name, JSON.stringify([stage.prompt, model, prompt]))
      }
    }
    walk(factory.workflow, '')
    walk(factory.round, 'round/')
    return all
  }
  const was = instructions(before)
  return [...instructions(after)].filter(([place, text]) => was.get(place) !== text).map(([place]) => place)
}

/** The same for two changes that add and remove the same lines, whatever else is in their factories. */
export function linesOf(before: SavedFactory, after: SavedFactory): string {
  const lines = (saved: SavedFactory, name: string) => (saved.files.get(name)?.toString('utf8') ?? '').split('\n').map((line) => line.trim().replace(/\s+/g, ' ')).filter((line) => line !== '')
  const names = [...new Set([...before.files.keys(), ...after.files.keys()])].sort()
  return JSON.stringify(names.flatMap((name) => {
    const [was, is] = [lines(before, name), lines(after, name)]
    const [added, removed] = [is.filter((line) => !was.includes(line)), was.filter((line) => !is.includes(line))]
    return added.length + removed.length > 0 ? [[name, added, removed]] : []
  }))
}
