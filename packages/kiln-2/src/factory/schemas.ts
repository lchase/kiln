import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import type { Problem } from './problem.js'
import commonSchema from './spec/common.schema.json' with { type: 'json' }
import factorySchema from './spec/factory.schema.json' with { type: 'json' }
import importSchema from './spec/import.schema.json' with { type: 'json' }
import scorerSchema from './spec/scorer.schema.json' with { type: 'json' }
import workerSchema from './spec/worker.schema.json' with { type: 'json' }
import automationSchema from './automation.schema.json' with { type: 'json' }
import kilnSchema from './x-kiln.schema.json' with { type: 'json' }
import type { Path, YamlSource } from './yaml-source.js'

// The spec's schemas use forms that ajv's strict mode warns about.
const ajv = new Ajv2020({ allErrors: true, strict: false, verbose: true })
ajv.addSchema(commonSchema, 'common.schema.json')
ajv.addSchema(importSchema, 'import.schema.json')
ajv.addSchema(factorySchema, 'factory.schema.json')
ajv.addSchema(kilnSchema)

const validators = {
  factory: ajv.compile({ $ref: 'factory.schema.json' }),
  blueprint: ajv.compile({ $ref: 'factory.schema.json#/$defs/blueprint' }),
  worker: ajv.compile(workerSchema),
  scorer: ajv.compile(scorerSchema),
  import: ajv.compile({ $ref: 'import.schema.json' }),
  additions: ajv.compile({ $ref: 'x-kiln.schema.json#/$defs/factory' }),
  repository: ajv.compile({ $ref: 'x-kiln.schema.json#/$defs/repository' }),
  route: ajv.compile({ $ref: 'x-kiln.schema.json#/$defs/route' }),
  stage: ajv.compile({ $ref: 'x-kiln.schema.json#/$defs/stage' }),
  gate: ajv.compile({ $ref: 'x-kiln.schema.json#/$defs/gate' }),
  group: ajv.compile({ $ref: 'x-kiln.schema.json#/$defs/group' }),
  automation: ajv.compile(automationSchema),
} satisfies Record<string, ValidateFunction>

/** Checks a value against a schema. `at` is where the value sits in its file. */
export function checkSchema(
  name: keyof typeof validators,
  source: YamlSource,
  value: unknown = source.value,
  at: Path = [],
): Problem[] {
  const validate = validators[name]
  if (validate(value)) return []

  const errors = (validate.errors ?? []).map((error) => ({ error, path: pathOf(error, value) }))
  const seen = new Set<string>()
  return errors.flatMap(({ error, path }) => {
    if (['if', 'propertyNames'].includes(error.keyword)) return []
    // `oneOf` and `anyOf` also report every alternative that was not meant. The deepest error is the useful one.
    const deeper = errors.some((other) => other.path.length > path.length && path.every((part, i) => part === other.path[i]))
    if (deeper && ['oneOf', 'anyOf', 'type', 'required'].includes(error.keyword)) return []
    const alternatives = errors.filter((other) => other.path.join('\0') === path.join('\0')).map((other) => other.error)
    const problem = source.problem([...at, ...path], explain(error, alternatives))
    const key = `${problem.line} ${problem.message}`
    if (seen.has(key)) return []
    seen.add(key)
    return [problem]
  })
}

function pathOf(error: ErrorObject, root: unknown): Path {
  const path: (string | number)[] = []
  let value = root
  for (const raw of error.instancePath.split('/').slice(1)) {
    const part = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    path.push(Array.isArray(value) ? Number(part) : part)
    value = (value as Record<string, unknown> | undefined)?.[part]
  }
  const params = error.params as Record<string, string | undefined>
  const key = params.additionalProperty ?? error.propertyName
  return key === undefined ? path : [...path, key]
}

function explain(error: ErrorObject, alternatives: ErrorObject[]): string {
  const composite = alternatives.some(({ keyword }) => keyword === 'oneOf' || keyword === 'anyOf')
  if (composite && ['oneOf', 'anyOf', 'type', 'required'].includes(error.keyword)) {
    const missing = unique(alternatives.filter((e) => e.keyword === 'required').map((e) => String(e.params.missingProperty)))
    if (missing.length > 0) return `needs one of these keys: ${missing.join(', ')}`
    const types = unique(alternatives.filter((e) => e.keyword === 'type').map((e) => String(e.params.type)))
    if (types.length > 0) return `must be one of: ${types.join(', ')}`
  }
  switch (error.keyword) {
    case 'additionalProperties':
      return "isn't a known key. Check the spelling"
    case 'false schema':
      return "can't be used together with the other keys here"
    case 'required':
      return `is missing "${error.params.missingProperty}"`
    case 'enum':
      return `must be one of: ${(error.params.allowedValues as unknown[]).map(String).join(', ')}`
    case 'const':
      return `must be ${JSON.stringify(error.params.allowedValue)}`
    case 'not':
      if (error.propertyName !== undefined) return 'is a reserved name'
      return typeof error.data === 'object' ? 'sets two keys that exclude each other' : "has a value that isn't allowed here"
    case 'pattern':
      return error.propertyName === undefined ? "has a value that isn't allowed here" : "isn't an allowed name"
    default:
      return error.message ?? 'is not valid'
  }
}

const unique = (values: string[]): string[] => [...new Set(values)]
