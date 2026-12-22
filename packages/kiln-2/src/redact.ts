const MASK = '[redacted]'

/** Names whose value is a secret: `GITHUB_TOKEN`, `apiKey`, `db-password`. */
const SECRET_NAME = String.raw`[\w-]*(?:token|secret|password|passwd|(?:api|access|private|secret|signing)[_-]?key)`
const IS_SECRET_NAME = new RegExp(`^${SECRET_NAME}$`, 'i')

/** Values that are secrets whatever they are called. */
const SECRET_SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bgh[pousr]_\w{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[\w-]{16,}/g,
  /\bxox[a-z]-[\w-]{10,}/g,
  /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g,
  /\bsk-[\w-]{20,}/g,
  /\bnpm_\w{20,}/g,
  /\bATATT[\w=-]{20,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
]

/** `NAME=value`, `name: "value"`, `"name": "value"`. A bare value counts
 * only after `=`, and not when it is a call, so prose and code survive. */
const ASSIGNED = new RegExp(
  String.raw`\b(${SECRET_NAME})(["']?\s*[:=]\s*)(?:"(?:[^"\\\n]|\\.)+"|'(?:[^'\\\n]|\\.)+')` +
    String.raw`|\b(${SECRET_NAME})(\s*=\s*)[^\s"'()]{8,}(?![^\s"'),;])`,
  'gi',
)
const AUTH_HEADER = /\b((?:proxy-)?authorization\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?)[^\s"']{8,}/gi
const BEARER = /\b(bearer\s+)[\w.~+/=-]{16,}/gi
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/gi

export interface Redactor {
  text(value: string): string
  /** The same value with every string inside it redacted. */
  json<T>(value: T): T
}

/** Removes secrets by their shape, by the name they are assigned to, and,
 * whatever they look like, the values of secret variables in `env`. */
export function createRedactor(env: NodeJS.ProcessEnv = process.env): Redactor {
  const known = Object.entries(env)
    .filter(([name, value]) => IS_SECRET_NAME.test(name) && (value?.length ?? 0) >= 8)
    .map(([, value]) => value as string)
    // Longest first, so a secret that contains another goes as a whole.
    .sort((a, b) => b.length - a.length)

  const text = (value: string): string => {
    let out = value
    for (const secret of known) out = out.replaceAll(secret, MASK)
    for (const shape of SECRET_SHAPES) out = out.replace(shape, MASK)
    return out
      .replace(URL_PASSWORD, `$1${MASK}`)
      .replace(AUTH_HEADER, `$1${MASK}`)
      .replace(BEARER, `$1${MASK}`)
      .replace(ASSIGNED, (_all, name1?: string, sep1?: string, name2?: string, sep2?: string) =>
        name1 !== undefined ? `${name1}${sep1}"${MASK}"` : `${name2}${sep2}${MASK}`,
      )
  }

  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return text(value)
    if (Array.isArray(value)) return value.map(walk)
    if (typeof value !== 'object' || value === null) return value
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        text(key),
        typeof inner === 'string' && inner !== '' && IS_SECRET_NAME.test(key) ? MASK : walk(inner),
      ]),
    )
  }

  return { text, json: <T>(value: T) => walk(value) as T }
}
