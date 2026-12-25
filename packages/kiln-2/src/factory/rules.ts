import type { JsonSchema } from './types.js'

const OPERATORS = ['==', '!=', '>=', '<=', '>', '<'] as const
export type Operator = (typeof OPERATORS)[number]
export type RuleValue = string | number | boolean

/** A fixed rule on a route, such as `tests.failed > 0`. */
export interface Rule {
  text: string
  output: string
  field: string[]
  operator: Operator
  value: RuleValue
}

const RULE = /^\s*([A-Za-z_][\w-]*)((?:\.[A-Za-z_][\w-]*)+)\s*(==|!=|>=|<=|>|<)\s*(.+?)\s*$/

/** Reads a rule. Throws with the reason when it isn't one. */
export function parseRule(text: string): Rule {
  const match = RULE.exec(text)
  if (!match) throw new Error(`"${text}" isn't a rule. Write it as output.field == value, with one of ${OPERATORS.join(' ')}`)
  const [, output = '', field = '', operator, value = ''] = match
  return { text, output, field: field.slice(1).split('.'), operator: operator as Operator, value: parseValue(value) }
}

function parseValue(text: string): RuleValue {
  const quoted = /^'([^']*)'$|^"([^"]*)"$/.exec(text)
  if (quoted) return quoted[1] ?? quoted[2] ?? ''
  if (text === 'true' || text === 'false') return text === 'true'
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  throw new Error(`${text} must be a number, true, false, or text in quotes`)
}

/** Why a rule could never be decided from an output with this schema, or undefined when it can. */
export function ruleMismatch(rule: Rule, schema: JsonSchema): string | undefined {
  let current = resolve(schema, schema)
  const walked = [rule.output]
  for (const name of rule.field) {
    const next = property(current, name)
    const parent = walked.join('.')
    walked.push(name)
    if (next === undefined) return `${parent} doesn't define "${name}"`
    // A rule on a field that may be missing would quietly not match.
    if (!(current.required as unknown[] | undefined)?.includes(name)) {
      return `${walked.join('.')} is optional in its schema. A rule needs a required field`
    }
    current = resolve(next, schema)
  }

  const field = walked.join('.')
  const allowed = 'const' in current ? [current.const] : (current.enum as unknown[] | undefined)
  const types = allowed ? allowed.map(typeName) : [current.type].flat().filter((type) => typeof type === 'string')
  if (types.length === 0) return `${field} has no type in its schema`

  const wanted = typeName(rule.value)
  if (!types.some((type) => type === wanted || (type === 'integer' && wanted === 'number'))) {
    return `${field} is ${[...new Set(types)].join(' or ')}, so it can't be compared with ${JSON.stringify(rule.value)}`
  }
  if (rule.operator !== '==' && rule.operator !== '!=') {
    return wanted === 'number' ? undefined : `${rule.operator} only works with numbers`
  }
  if (allowed && !allowed.includes(rule.value)) {
    return `${field} is never ${JSON.stringify(rule.value)}. It can be ${allowed.map((v) => JSON.stringify(v)).join(', ')}`
  }
  return undefined
}

export function property(schema: JsonSchema, name: string): JsonSchema | undefined {
  const properties = schema.properties as Record<string, unknown> | undefined
  const found = properties && Object.hasOwn(properties, name) ? properties[name] : undefined
  return isSchema(found) ? found : undefined
}

/** Follows references to other places in the same schema. */
export function resolve(schema: JsonSchema, root: JsonSchema, depth = 0): JsonSchema {
  const ref = schema.$ref
  if (typeof ref !== 'string' || !ref.startsWith('#/') || depth > 20) return schema
  let target: unknown = root
  for (const part of ref.slice(2).split('/')) {
    target = (target as Record<string, unknown> | undefined)?.[part.replaceAll('~1', '/').replaceAll('~0', '~')]
  }
  return isSchema(target) ? resolve(target, root, depth + 1) : schema
}

export const isSchema = (value: unknown): value is JsonSchema =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const typeName = (value: unknown): string => (value === null ? 'null' : typeof value)
