import { property, resolve } from './rules.js'
import type { JsonSchema } from './types.js'

/** A place in an output, such as `review.findings.file`. A list on the way stands for each of its items. */
export interface Field {
  text: string
  output: string
  path: string[]
}

/** A claim in a stage's answer that Kiln can look into itself. */
export type Check =
  /** `field` holds every value of `source`, which another stage gave, and no others. */
  | { kind: 'every'; source: Field; field: Field }
  /** The stage changed these files. */
  | { kind: 'changed'; field: Field }
  /** These files exist, and have the line that `line` names beside each. */
  | { kind: 'exists'; field: Field; line?: string }
  /** The pull request that is read changes these lines, or shows them beside a change. */
  | { kind: 'inChange'; field: Field; line: string }
  /** One entry for each comment that you made on the pull request before, and no others. */
  | { kind: 'earlier'; field: Field }
  /** These words are in the ticket. */
  | { kind: 'quoted'; field: Field }
  /** The lock files have each of these packages in the versions beside it, and in no others. */
  | { kind: 'installed'; field: Field; versions: string }
  /** The stage handed these files over. */
  | { kind: 'handedOver'; field: Field }

export interface RawCheck {
  every?: string
  in?: string
  changed?: string
  exists?: string
  line?: string
  installed?: string
  versions?: string
  handedOver?: string
}

const FIELD = /^([A-Za-z_][\w-]*)((?:\.[A-Za-z_][\w-]*)+)$/

/** Reads one entry under `checks`. Throws with the reason when it isn't one. */
export function parseCheck(raw: RawCheck): Check {
  switch (Object.keys(raw).sort().join(' ')) {
    case 'every in':
      return { kind: 'every', source: parseField(raw.every), field: parseField(raw.in) }
    case 'changed':
      return { kind: 'changed', field: parseField(raw.changed) }
    case 'exists':
      return { kind: 'exists', field: parseField(raw.exists) }
    case 'exists line': {
      const [field, line] = [parseField(raw.exists), parseField(raw.line)]
      if (parentOf(field) !== parentOf(line)) throw new Error(`${line.text} must be beside ${field.text}`)
      return { kind: 'exists', field, line: line.path.at(-1) }
    }
    case 'installed versions': {
      const [field, versions] = [parseField(raw.installed), parseField(raw.versions)]
      if (parentOf(field) !== parentOf(versions)) throw new Error(`${versions.text} must be beside ${field.text}`)
      return { kind: 'installed', field, versions: versions.path.at(-1)! }
    }
    case 'handedOver':
      return { kind: 'handedOver', field: parseField(raw.handedOver) }
    default:
      throw new Error('must be one of: { every, in }, { changed }, { exists }, { exists, line }, { installed, versions }, { handedOver }')
  }
}

export function parseField(text = ''): Field {
  const [, output, path] = FIELD.exec(text) ?? []
  if (!output || !path) throw new Error(`"${text}" isn't a field. Write it as output.field`)
  return { text, output, path: path.slice(1).split('.') }
}

const parentOf = ({ text }: Field) => text.slice(0, text.lastIndexOf('.'))

/** Why this field can't hold values of these types, or undefined when it can. */
export function fieldMismatch({ text, output, path }: Field, schema: JsonSchema, types: string[]): string | undefined {
  let current = itemOf(schema, schema)
  let walked = output
  for (const name of path) {
    const next = property(current, name)
    if (!next) return `${walked} doesn't define "${name}"`
    walked += `.${name}`
    current = itemOf(next, schema)
  }
  const type = current.type ?? (Array.isArray(current.enum) ? typeof current.enum[0] : undefined)
  return types.includes(String(type)) ? undefined : `${text} must be ${types.join(' or ')} in its schema, or a list of them`
}

/** What a list holds, or the schema itself when it is no list. */
function itemOf(schema: JsonSchema, root: JsonSchema): JsonSchema {
  const found = resolve(schema, root)
  return found.type === 'array' && typeof found.items === 'object' && found.items !== null ? itemOf(found.items as JsonSchema, root) : found
}

/** Every value that an output has there. */
export function valuesAt(value: unknown, path: string[]): unknown[] {
  if (Array.isArray(value)) return value.flatMap((item) => valuesAt(item, path))
  if (value === undefined || value === null) return []
  const [name, ...rest] = path
  return name === undefined ? [value] : valuesAt((value as Record<string, unknown>)[name], rest)
}
