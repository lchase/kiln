import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { SandboxConfig } from './run/sandbox.js'
import { Ajv2020, type JSONSchemaType } from 'ajv/dist/2020.js'

/** Where work comes from, next to what you add by hand. A source that isn't here is off. */
export interface SourcesConfig {
  github?: {
    /** The label that marks an issue as ready. Not needed when the factory's automations say what to look for. */
    label?: string
    /** The most tasks it may add in any 24 hours. Default 10. */
    newTasksPerDay?: number
    /** Issues with up to this many sub-issues start without your approval when their order is clear. Without this, all ask. */
    startPlansUpTo?: number
    /** The label that shows each status on the issue. Without this, Kiln writes nothing to GitHub. */
    statusLabels?: { started?: string; needsYou?: string; inReview?: string; done?: string }
  }
  /** Folders of markdown tickets that you add. */
  folders?: { /** The same for a folder's tickets. */ startPlansUpTo?: number }
}

/** `config.json` in Kiln's home folder. */
export interface Config {
  /** The factory folder. A relative path starts at Kiln's home folder. */
  factory: string
  /** Where to fetch a repository from, by `owner/name`: a URL or a folder. Default: GitHub. */
  repos?: Record<string, string>
  /** How many tasks may run at the same time. Default 3. */
  tasksAtOnce?: number
  /** `mock` replays prepared answers and costs nothing. Default: `claude-code`. */
  adapter?: 'claude-code' | 'mock'
  sandbox?: SandboxConfig
  sources?: SourcesConfig
}

const STATUS_LABEL = { type: 'string', minLength: 1, pattern: '^[^,]+$', nullable: true } as const

export const SCHEMA: JSONSchemaType<Config> = {
  type: 'object',
  required: ['factory'],
  additionalProperties: false,
  properties: {
    factory: { type: 'string', minLength: 1 },
    repos: { type: 'object', required: [], additionalProperties: { type: 'string', minLength: 1 }, nullable: true },
    tasksAtOnce: { type: 'integer', minimum: 1, nullable: true },
    adapter: { type: 'string', enum: ['claude-code', 'mock'], nullable: true },
    sandbox: {
      type: 'object',
      required: [],
      additionalProperties: false,
      nullable: true,
      properties: {
        // Only names that shuru compares as they are. A pattern such as `*.com` would open more than it says.
        allow: { type: 'array', items: { type: 'string', pattern: '^[a-z0-9-]+(\\.[a-z0-9-]+)+$' }, nullable: true },
        checkpoint: { type: 'string', pattern: '^[\\w][\\w.-]*$', nullable: true },
        diskSizeMb: { type: 'integer', minimum: 4096, nullable: true },
        memoryMb: { type: 'integer', minimum: 512, nullable: true },
        cpus: { type: 'integer', minimum: 1, nullable: true },
        dnsResolver: { type: 'string', pattern: '^((25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(25[0-5]|2[0-4]\\d|1?\\d?\\d)$', nullable: true },
      },
    },
    sources: {
      type: 'object',
      required: [],
      additionalProperties: false,
      nullable: true,
      properties: {
        github: {
          type: 'object',
          required: [],
          // On its own, newTasksPerDay would do nothing.
          anyOf: [{ required: ['label'] }, { required: ['statusLabels'] }, { required: ['startPlansUpTo'] }],
          additionalProperties: false,
          nullable: true,
          properties: {
            label: { type: 'string', minLength: 1, pattern: '^[^,]+$', nullable: true },
            newTasksPerDay: { type: 'integer', minimum: 1, nullable: true },
            startPlansUpTo: { type: 'integer', minimum: 1, nullable: true },
            statusLabels: {
              type: 'object',
              required: [],
              additionalProperties: false,
              nullable: true,
              properties: { started: STATUS_LABEL, needsYou: STATUS_LABEL, inReview: STATUS_LABEL, done: STATUS_LABEL },
            },
          },
        },
        folders: {
          type: 'object',
          required: [],
          additionalProperties: false,
          nullable: true,
          properties: { startPlansUpTo: { type: 'integer', minimum: 1, nullable: true } },
        },
      },
    },
  },
}

/** Undefined when there is no `config.json` yet. */
export function readConfig(home: string): Config | undefined {
  const file = path.join(home, 'config.json')
  if (!existsSync(file)) return undefined
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`${file} isn't valid JSON: ${(err as Error).message}`)
  }
  const ajv = new Ajv2020({ allErrors: true })
  const validate = ajv.compile(SCHEMA)
  if (!validate(value)) {
    const problems = (validate.errors ?? []).map(({ instancePath, message, params }) => {
      const extra = (params as { additionalProperty?: string }).additionalProperty
      return extra ? `"${extra}" isn't a known setting` : `${instancePath.slice(1) || 'it'} ${message}`
    })
    throw new Error(`${file}: ${problems.join('. ')}`)
  }
  return { ...value, factory: path.resolve(home, value.factory) }
}
