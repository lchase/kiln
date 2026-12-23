import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeIssue {
  number: number
  title?: string
  body?: string | null
  labels?: string[]
  state?: 'open' | 'closed'
  author?: string | null
  isPullRequest?: boolean
  /** GitHub's own links, as `owner/repo#12`. */
  blockedBy?: string[]
}

/** The few GitHub questions that Kiln asks, answered from memory in GitHub's own shapes. */
export async function startFakeGitHub(repos: Record<string, FakeIssue[]>) {
  const github = {
    repos,
    token: 'good-token',
    writers: ['lawrence'],
    /** When set, every answer is this. */
    broken: undefined as { status: number; headers?: Record<string, string>; body?: string } | undefined,
    asked: [] as string[],
    /** Everything Kiln changed, such as `POST /repos/…`. */
    written: [] as string[],
    url: '',
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  }
  const toJson = (repo: string, { number, title, body, labels = ['ready'], state = 'open', author = 'lawrence', isPullRequest }: FakeIssue) => ({
    number,
    title: title ?? `Issue ${number}`,
    body: body ?? null,
    html_url: `https://github.com/${repo}/${isPullRequest ? 'pull' : 'issues'}/${number}`,
    state,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, number)).toISOString(),
    user: author === null ? null : { login: author },
    labels: labels.map((name) => ({ name })),
    ...(isPullRequest ? { pull_request: {} } : {}),
  })
  const find = (key: string) => {
    const [repo, number] = key.split('#') as [string, string]
    const issue = github.repos[repo]?.find((candidate) => candidate.number === Number(number))
    return issue && toJson(repo, issue)
  }

  const answer = (url: URL): unknown => {
    const [, , owner, name, kind, id, more] = url.pathname.split('/').map(decodeURIComponent)
    const repo = `${owner}/${name}`
    const issues = github.repos[repo]
    if (!issues) return undefined
    if (kind === 'collaborators' && more === 'permission') return { permission: github.writers.includes(id ?? '') ? 'write' : 'read' }
    if (kind !== 'issues') return undefined
    if (id === undefined) {
      const { labels, state, per_page: size, page } = Object.fromEntries(url.searchParams) as Record<string, string>
      const matching = issues.map((issue) => toJson(repo, issue)).filter((issue) => issue.state === state && issue.labels.some((label) => label.name === labels))
      // Newest first, as GitHub does.
      return matching.reverse().slice((Number(page) - 1) * Number(size), Number(page) * Number(size))
    }
    if (more === 'dependencies') return issues.find(({ number }) => number === Number(id))?.blockedBy?.map(find) ?? []
    return find(`${repo}#${id}`)
  }

  /** Adding and removing labels. */
  const write = async (req: IncomingMessage, url: URL): Promise<unknown> => {
    const [, , owner, name, , id, , label] = url.pathname.split('/').map(decodeURIComponent)
    const issue = github.repos[`${owner}/${name}`]?.find(({ number }) => number === Number(id))
    if (!issue) return undefined
    issue.labels ??= ['ready']
    if (req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += String(chunk)
      issue.labels = [...issue.labels, ...(JSON.parse(body) as { labels: string[] }).labels]
    } else {
      if (!issue.labels.includes(label ?? '')) return undefined
      issue.labels = issue.labels.filter((other) => other !== label)
    }
    return issue.labels.map((other) => ({ name: other }))
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    github.asked.push(url.pathname)
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body))
    if (github.broken) return void send(github.broken.status, github.broken.body ?? { message: 'broken' }, github.broken.headers)
    if (req.headers.authorization !== `Bearer ${github.token}`) return void send(401, { message: 'Bad credentials' })
    if (req.method !== 'GET') github.written.push(`${req.method} ${decodeURIComponent(url.pathname)}`)
    const body = req.method === 'GET' ? answer(url) : await write(req, url)
    if (body === undefined) send(404, { message: 'Not Found' })
    else send(200, body)
  })
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve))
  github.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return github
}
