import type { ChangedFile, Risk } from './task.js'

/*
 * How closely to look at a change, from its size and the files it touches. The rules are here and not in the repository,
 * so no agent can change them. It is only a label, and approves nothing.
 */

const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|Cargo\.lock|Gemfile\.lock|composer\.lock)$/
const DEPENDENCIES = /(^|\/)(package\.json|requirements[^/]*\.txt|pyproject\.toml|Pipfile|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?)$/
const DEPLOYMENT = /^\.github\/workflows\/|(^|\/)(Dockerfile[^/]*|docker-compose[^/]*|\.gitlab-ci\.yml|Jenkinsfile)$|\.tf$/

/** By a whole word in the path, so `author` is no login. */
const SENSITIVE: [string, Set<string>][] = [
  ['logins and access', new Set(['auth', 'authn', 'authz', 'authentication', 'authorization', 'login', 'logout', 'signin', 'signup', 'session', 'sessions', 'password', 'passwords', 'oauth', 'sso', 'jwt', 'permission', 'permissions', 'acl', 'rbac'])],
  ['payments', new Set(['payment', 'payments', 'billing', 'invoice', 'invoices', 'checkout', 'refund', 'refunds', 'stripe', 'payroll'])],
  ['secrets and encryption', new Set(['crypto', 'encrypt', 'encryption', 'decrypt', 'secret', 'secrets', 'credential', 'credentials', 'dotenv'])],
  ['stored data', new Set(['migration', 'migrations', 'sql', 'prisma'])],
]

const DOCS = /\.(md|mdx|rst)$/

const wordsIn = (file: string) => file.replace(/(^|\/)\.env\b/, '$1dotenv').replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z\d]+/)

const MAX_NAMED = 3
const named = (files: ChangedFile[]) =>
  files.slice(0, MAX_NAMED).map(({ name }) => name).join(', ') + (files.length > MAX_NAMED ? ` and ${files.length - MAX_NAMED} more` : '')

export function riskOf(files: ChangedFile[]): Risk {
  const code = files.filter(({ name, isTest }) => !isTest && !LOCK.test(name) && !DOCS.test(name))
  const lines = code.reduce((sum, { added, removed }) => sum + added + removed, 0)
  const size = `${lines} lines in ${code.length === 1 ? '1 file' : `${code.length} files`}, without tests and docs`
  const [high, medium]: [string[], string[]] = [[], []]

  if (lines > 800 || code.length > 30) high.push(`It is very large: ${size}`)
  else if (lines > 200 || code.length > 10) medium.push(`It is large: ${size}`)
  for (const [what, words] of SENSITIVE) {
    const touched = code.filter(({ name }) => wordsIn(name).some((word) => words.has(word)))
    if (touched.length > 0) high.push(`It touches ${what}: ${named(touched)}`)
  }
  for (const [what, pattern] of [['how it is built or deployed', DEPLOYMENT], ['what it depends on', DEPENDENCIES]] as const) {
    const touched = code.filter(({ name }) => pattern.test(name))
    if (touched.length > 0) medium.push(`It touches ${what}: ${named(touched)}`)
  }
  if (high.length > 0) return { level: 'high', reasons: [...high, ...medium] }
  if (medium.length > 0) return { level: 'medium', reasons: medium }
  return { level: 'low', reasons: ['It is small, and touches no file that is known to be sensitive'] }
}
