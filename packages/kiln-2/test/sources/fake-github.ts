import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

export interface FakeIssue {
  number: number
  title?: string
  body?: string | null
  labels?: string[]
  state?: 'open' | 'closed'
  stateReason?: string
  author?: string | null
  isPullRequest?: boolean
  createdAt?: string
  updatedAt?: string
  /** GitHub's own links, as `owner/repo#12`. */
  blockedBy?: string[]
  /** Its sub-issues, as `owner/repo#12`. */
  parts?: string[]
}

export interface FakeCheck {
  name: string
  status: string
  conclusion: string | null
  [more: string]: unknown
}

export interface FakePullRequest {
  number: number
  title: string
  body: string
  head: string
  base: string
  draft: boolean
  sha: string
  state?: 'open' | 'closed'
  merged?: boolean
  updatedAt?: string
  reviews?: object[]
  comments?: object[]
  lineComments?: object[]
  checks?: FakeCheck[]
  statuses?: { context: string; state: string }[]
  author?: string | null
  /** Who is asked for a review, by name and by team. */
  reviewers?: string[]
  teams?: string[]
  /** What happened to it, such as a request for a review. */
  events?: object[]
  mergeable?: boolean | null
  mergeState?: string
  reviewDecision?: string
  /** The first comments of the threads that are resolved. */
  resolved?: number[]
}

/** The few GitHub questions that Kiln asks, answered from memory in GitHub's own shapes. */
export async function startFakeGitHub(repos: Record<string, FakeIssue[]>) {
  let changes = 0
  const github = {
    repos,
    token: 'good-token',
    writers: ['lawrence'],
    /** Whose token it is. */
    user: 'lawrence',
    /** Refuses to say who may write. */
    hidesWriters: false,
    /** When set, every answer is this. */
    broken: undefined as { status: number; headers?: Record<string, string>; body?: string } | undefined,
    pulls: [] as FakePullRequest[],
    hasDrafts: true,
    refusesPull: false,
    /** Refuses every review, with these words. */
    refusesReview: undefined as string | undefined,
    /** Takes the next review, then loses the connection before the answer. */
    losesReview: false,
    /** Opens the pull request, then loses the connection before the answer. */
    losesAnswer: false,
    /** Called once a pull request is there, before the answer. */
    onOpened: () => {},
    /** Refuses every push, with these words. */
    refusesPush: undefined as string | undefined,
    /** Refuses to mark a thread as resolved, or a pull request as ready. */
    refusesResolve: false,
    /** Where its repositories are, for `git`. */
    root: mkdtempSync(path.join(tmpdir(), 'kiln2-github-')),
    /** Puts a repository there. */
    host(repo: string, from: string) {
      const to = path.join(github.root, `${repo}.git`)
      execFileSync('git', ['clone', '--quiet', '--bare', from, to])
      execFileSync('git', ['-C', to, 'config', 'http.receivepack', 'true'])
      github.repos[repo] ??= []
    },
    gitDir: (repo: string) => path.join(github.root, `${repo}.git`),
    git: (repo: string, ...args: string[]) => execFileSync('git', ['-C', path.join(github.root, `${repo}.git`), ...args], { encoding: 'utf8' }).trim(),
    branches: (repo: string) => github.git(repo, 'branch', '--list', '--format=%(refname:short)', 'kiln2/*').split('\n').filter(Boolean),
    asked: [] as string[],
    /** How many questions count against the limit. Those with an unchanged answer don't. */
    counted: 0,
    left: 5000,
    /** GitHub's checks on commits other than what a pull request says, by commit. */
    checks: {} as Record<string, FakeCheck[]>,
    /** What the jobs of GitHub Actions printed, by number. */
    logs: {} as Record<number, string>,
    /** Changes a pull request, which gives it a new time. */
    change(number: number, more: Partial<FakePullRequest>) {
      const pull = github.pulls.find((candidate) => candidate.number === number)!
      changes += 1
      Object.assign(pull, { updatedAt: new Date(Date.UTC(2026, 0, 3, 0, 0, changes)).toISOString() }, more)
    },
    /** Its author asks for a review. */
    askForReview(number: number, login = 'lawrence', at = new Date(Date.now() + 1000)) {
      const { events = [], reviewers = [] } = github.pulls.find((candidate) => candidate.number === number)!
      github.change(number, { reviewers: [...reviewers, login], events: [...events, { event: 'review_requested', created_at: at.toISOString(), requested_reviewer: { login } }] })
    },
    /** Everything Kiln changed, such as `POST /repos/…`. */
    written: [] as string[],
    url: '',
    close: () => new Promise<void>((resolve) => void server.close(() => resolve())),
  }
  const toJson = (repo: string, { number, title, body, labels = ['ready'], state = 'open', author = 'lawrence', isPullRequest, createdAt, updatedAt, stateReason, parts = [] }: FakeIssue) => ({
    sub_issues_summary: { total: parts.length },
    number,
    title: title ?? `Issue ${number}`,
    body: body ?? null,
    html_url: `https://github.com/${repo}/${isPullRequest ? 'pull' : 'issues'}/${number}`,
    state,
    state_reason: stateReason ?? (state === 'closed' ? 'completed' : null),
    created_at: createdAt ?? new Date(Date.UTC(2026, 0, 1, 0, number)).toISOString(),
    updated_at: updatedAt ?? new Date(Date.UTC(2026, 0, 2, 0, number)).toISOString(),
    user: author === null ? null : { login: author, type: author.endsWith('[bot]') ? 'Bot' : 'User' },
    labels: labels.map((name) => ({ name })),
    ...(isPullRequest ? { pull_request: {} } : {}),
  })
  const find = (key: string) => {
    const [repo, number] = key.split('#') as [string, string]
    const issue = github.repos[repo]?.find((candidate) => candidate.number === Number(number))
    return issue && toJson(repo, issue)
  }

  const pullToJson = (repo: string, { number, title, body, draft, sha, head, base, author, reviewers = [], teams = [], updatedAt }: FakePullRequest) => ({ number, title, body, created_at: new Date(Date.UTC(2026, 0, 1, 0, number)).toISOString(), updated_at: updatedAt ?? new Date(Date.UTC(2026, 0, 3)).toISOString(), user: author === null ? null : { login: author ?? 'lawrence', type: author?.endsWith('[bot]') ? 'Bot' : 'User' }, requested_reviewers: reviewers.map((login) => ({ login })), requested_teams: teams.map((slug) => ({ slug })), node_id: `PR_${number}`, html_url: `https://github.com/${repo}/pull/${number}`, draft, state: 'open', head: { sha, ref: head }, base: { ref: base, repo: { default_branch: 'trunk' } } })
  const said = (all: object[] = []) => all.map((one, index) => ({ id: index + 1, user: { login: 'maria', type: 'User' }, body: '', html_url: `https://github.com/said/${index + 1}`, ...one }))
  /** One pull request, with what its branch has now. */
  const onePull = (repo: string, pull: FakePullRequest, more: string | undefined) => {
    if (more === 'reviews') return said(pull.reviews)
    if (more === 'comments') return said(pull.lineComments)
    const { state = 'open', merged = false, updatedAt = new Date(Date.UTC(2026, 0, 3)).toISOString() } = pull
    if (state === 'open') {
      pull.sha = github.git(repo, 'rev-parse', `refs/heads/${pull.head}`)
      github.git(repo, 'update-ref', `refs/pull/${pull.number}/head`, pull.sha)
    }
    return { ...pullToJson(repo, pull), state, merged, mergeable: pull.mergeable ?? null, mergeable_state: pull.mergeState ?? 'unknown', updated_at: updatedAt, merged_by: merged ? { login: 'maria' } : null, merge_commit_sha: merged ? 'f'.repeat(40) : null }
  }
  const branchesOf = async (repo: string, prefix: string) => {
    const { stdout } = await promisify(execFile)('git', ['-C', path.join(github.root, `${repo}.git`), 'for-each-ref', '--format=%(refname) %(objectname)'])
    return stdout.split('\n').flatMap((line) => {
      const [ref, sha] = line.split(' ')
      return ref?.startsWith(`refs/heads/${prefix}`) ? [{ ref, object: { sha } }] : []
    })
  }

  const textOf = async (req: IncomingMessage) => {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    return text
  }

  const answer = async (url: URL): Promise<unknown> => {
    if (url.pathname === '/user') return { login: github.user }
    const [, , owner, name, kind, id, more] = url.pathname.split('/').map(decodeURIComponent)
    const repo = `${owner}/${name}`
    const issues = github.repos[repo]
    if (!issues) return undefined
    if (kind === undefined) return { default_branch: github.git(repo, 'symbolic-ref', '--short', 'HEAD') }
    if (kind === 'git') return branchesOf(repo, url.pathname.split('/heads/')[1] ?? '')
    if (kind === 'pulls' && id !== undefined) {
      const pull = github.pulls.find(({ number }) => number === Number(id))
      return pull && onePull(repo, pull, more)
    }
    if (kind === 'compare') {
      const [from, to] = id!.split('...') as [string, string]
      const ahead = Number(github.git(repo, 'rev-list', '--count', `${from}..${to}`))
      return { status: github.git(repo, 'merge-base', from, to) === from ? 'ahead' : 'diverged', ahead_by: ahead }
    }
    if (kind === 'commits' && id === undefined) {
      const count = url.searchParams.get('per_page') ?? '30'
      return github.git(repo, 'log', '--format=%H', `-${count}`, url.searchParams.get('sha') ?? 'HEAD').split('\n').map((sha) => ({ sha }))
    }
    if (kind === 'check-runs' && more === 'annotations') return Object.values(github.checks).flat().find((check) => check.id === Number(id))?.annotations
    if (kind === 'commits') {
      const { checks = github.checks[id ?? ''] ?? [], statuses = [] } = github.pulls.find(({ sha }) => sha === id) ?? {}
      return more === 'status' ? { statuses } : { total_count: checks.length, check_runs: checks }
    }
    if (kind === 'issues' && more === 'events') return github.pulls.find(({ number }) => number === Number(id))?.events ?? []
    if (kind === 'issues' && more === 'comments') return said(github.pulls.find(({ number }) => number === Number(id))?.comments)
    if (kind === 'pulls' && !url.searchParams.has('head')) return url.searchParams.get('page') === '1' ? github.pulls.filter(({ state = 'open' }) => state === url.searchParams.get('state')).map((pull) => pullToJson(repo, pull)).reverse() : []
    if (kind === 'pulls') return github.pulls.filter(({ head }) => `${owner}:${head}` === url.searchParams.get('head')).map((pull) => pullToJson(repo, pull))
    if (kind === 'collaborators' && more === 'permission') return { permission: github.writers.includes(id ?? '') ? 'write' : 'read' }
    if (kind !== 'issues') return undefined
    if (id === undefined) {
      const { labels, state, per_page: size, page } = Object.fromEntries(url.searchParams) as Record<string, string>
      const matching = issues.map((issue) => toJson(repo, issue)).filter((issue) => issue.state === state && issue.labels.some((label) => label.name === labels))
      // Newest first, as GitHub does.
      return matching.reverse().slice((Number(page) - 1) * Number(size), Number(page) * Number(size))
    }
    if (more === 'dependencies') return issues.find(({ number }) => number === Number(id))?.blockedBy?.map(find) ?? []
    if (more === 'sub_issues') return issues.find(({ number }) => number === Number(id))?.parts?.map(find) ?? []
    if (more === 'parent') {
      const [parent] = Object.entries(github.repos).flatMap(([other, all]) => all.filter(({ parts }) => parts?.includes(`${repo}#${id}`)).map(({ number }) => `${other}#${number}`))
      return parent && find(parent)
    }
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

  /** A new pull request, or the status and words of the refusal. */
  const open = async (repo: string, req: IncomingMessage) => {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    const pull = JSON.parse(text) as Omit<FakePullRequest, 'number' | 'sha'>
    const refuse = (message: string) => ({ status: 422, body: { message: 'Validation Failed', errors: [{ message }] } })
    if (github.refusesPull) return { status: 403, body: { message: 'Resource not accessible by personal access token' } }
    if (pull.draft && !github.hasDrafts) return { status: 422, body: { message: 'Draft pull requests are not supported in this repository.' } }
    if (github.pulls.some(({ head }) => head === pull.head)) return refuse(`A pull request already exists for ${pull.head}.`)
    const [branch] = (await branchesOf(repo, pull.head)).filter(({ ref }) => ref === `refs/heads/${pull.head}`)
    if (!branch) return refuse('head is invalid')
    const opened = { ...pull, number: github.pulls.length + 1, sha: branch.object.sha ?? '' }
    github.pulls.push(opened)
    return { status: 201, body: pullToJson(repo, opened) }
  }

  type FakeComment = { id: number; body: string; in_reply_to_id?: number }
  const linesOf = (pull: FakePullRequest) => said(pull.lineComments) as FakeComment[]

  /** Replies to a comment on a line, as the account that the token belongs to. */
  const reply = async (number: number, comment: number, req: IncomingMessage) => {
    const pull = github.pulls.find((candidate) => candidate.number === number)
    if (!pull || !linesOf(pull).some(({ id, in_reply_to_id }) => id === comment && in_reply_to_id === undefined)) return undefined
    const { body } = JSON.parse(await textOf(req)) as { body: string }
    const id = 9000 + (pull.lineComments?.length ?? 0)
    const said = { id, body, in_reply_to_id: comment, path: 'export.txt', user: { login: 'lawrence', type: 'User' } }
    github.change(number, { lineComments: [...(pull.lineComments ?? []), said] })
    return said
  }

  const comment = async (number: number, req: IncomingMessage) => {
    const pull = github.pulls.find((candidate) => candidate.number === number)
    if (!pull) return undefined
    const { body } = JSON.parse(await textOf(req)) as { body: string }
    const said = { id: 8000 + (pull.comments?.length ?? 0), body, user: { login: 'lawrence', type: 'User' } }
    github.change(number, { comments: [...(pull.comments ?? []), said] })
    return said
  }

  /** A review with all its comments, as the account that the token belongs to. */
  const review = async (number: number, req: IncomingMessage) => {
    const pull = github.pulls.find((candidate) => candidate.number === number)!
    const sent = JSON.parse(await textOf(req)) as { body: string; comments: { path: string; line: number; body: string }[] }
    const said = { ...sent, submitted_at: new Date().toISOString(), id: 7000 + (pull.reviews?.length ?? 0), html_url: `https://github.com/review/${pull.reviews?.length ?? 0}`, user: { login: github.user, type: 'User' }, state: 'COMMENTED' }
    const before = pull.lineComments ?? []
    // Then it no longer waits for that person's review.
    github.change(number, { reviews: [...(pull.reviews ?? []), said], reviewers: pull.reviewers?.filter((login) => login.toLowerCase() !== github.user), lineComments: [...before, ...sent.comments.map((comment, index) => ({ ...comment, id: 6000 + before.length + index, user: said.user }))] })
    return said
  }

  /** The few things that Kiln asks GraphQL. */
  const graph = async (req: IncomingMessage) => {
    const { query, variables } = JSON.parse(await textOf(req)) as { query: string; variables: { id?: string; pull?: number } }
    if (query.startsWith('query')) {
      const pull = github.pulls.find(({ number }) => number === variables.pull)!
      if (query.includes('reviewDecision')) return { data: { repository: { pullRequest: { reviewDecision: pull.reviewDecision ?? null } } } }
      const nodes = linesOf(pull).filter(({ in_reply_to_id }) => in_reply_to_id === undefined).map(({ id }) => ({ id: `${pull.number}/${id}`, isResolved: pull.resolved?.includes(id) ?? false, comments: { nodes: [{ fullDatabaseId: String(id) }] } }))
      return { data: { repository: { pullRequest: { reviewThreads: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } } }
    }
    if (github.refusesResolve) return { data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] }
    if (query.includes('markPullRequestReadyForReview')) {
      github.change(Number(variables.id!.slice('PR_'.length)), { draft: false })
      github.written.push(`ready ${variables.id}`)
      return { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }
    }
    const [number, comment] = variables.id!.split('/').map(Number)
    const pull = github.pulls.find((candidate) => candidate.number === number)!
    pull.resolved = [...(pull.resolved ?? []), comment!]
    github.written.push(`resolve ${comment}`)
    return { data: { resolveReviewThread: { thread: { id: variables.id } } } }
  }

  /** `git fetch` is open to all, and `git push` needs the token. */
  const serveGit = (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const isPush = `${url.pathname}${url.search}`.includes('git-receive-pack')
    if (isPush && req.headers.authorization !== `Basic ${Buffer.from(`x-access-token:${github.token}`).toString('base64')}`) {
      return void res.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' }).end()
    }
    if (isPush && github.refusesPush) return void res.writeHead(403, { 'content-type': 'text/plain' }).end(github.refusesPush)
    const env = {
      ...process.env,
      GIT_PROJECT_ROOT: github.root, GIT_HTTP_EXPORT_ALL: '1', REMOTE_USER: 'kiln', REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), CONTENT_TYPE: req.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '', GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
    }
    const backend = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    backend.stdin.on('error', () => {})
    req.pipe(backend.stdin)
    const chunks: Buffer[] = []
    backend.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    backend.on('close', () => {
      const out = Buffer.concat(chunks)
      const end = out.indexOf('\r\n\r\n')
      const headers = Object.fromEntries(out.subarray(0, end).toString().split('\r\n').map((line) => line.split(': ') as [string, string]))
      const { Status: status = '200', ...rest } = headers
      res.writeHead(Number.parseInt(status, 10), rest).end(out.subarray(end + 4))
    })
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/repos/') && url.pathname !== '/graphql' && url.pathname !== '/user') return serveGit(req, res, url)
    github.asked.push(url.pathname)
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body))
    if (github.broken) return void send(github.broken.status, github.broken.body ?? { message: 'broken' }, github.broken.headers)
    if (req.headers.authorization !== `Bearer ${github.token}`) return void send(401, { message: 'Bad credentials' })
    if (url.pathname === '/graphql') return void send(200, await graph(req))
    const job = /\/actions\/jobs\/(\d+)\/logs$/.exec(url.pathname)?.[1]
    if (job !== undefined) {
      const log = github.logs[Number(job)]
      if (log === undefined) return void send(410, { message: 'Gone' })
      return void res.writeHead(200, { 'content-type': 'text/plain' }).end(log)
    }
    if (req.method !== 'GET') github.written.push(`${req.method} ${decodeURIComponent(url.pathname)}`)
    if (req.method === 'POST' && url.pathname.endsWith('/pulls')) {
      const { status, body } = await open(url.pathname.split('/').slice(2, 4).join('/'), req)
      github.onOpened()
      if (github.losesAnswer) return void res.destroy()
      return void send(status, body)
    }
    if (github.hidesWriters && url.pathname.endsWith('/permission')) return void send(403, { message: 'Must have push access to view collaborator permission.' })
    const [, reviewed] = /\/pulls\/(\d+)\/reviews$/.exec(url.pathname) ?? []
    if (reviewed !== undefined && req.method === 'POST') {
      if (github.refusesReview) return void send(422, { message: github.refusesReview })
      const said = await review(Number(reviewed), req)
      if (!github.losesReview) return void send(200, said)
      github.losesReview = false
      return void res.destroy()
    }
    const [, onPull] = /\/issues\/(\d+)\/comments$/.exec(url.pathname) ?? []
    const [, pull, answered] = /\/pulls\/(\d+)\/comments\/(\d+)\/replies$/.exec(url.pathname) ?? []
    const body = answered !== undefined ? await reply(Number(pull), Number(answered), req) : onPull !== undefined && req.method === 'POST' ? await comment(Number(onPull), req) : req.method === 'GET' ? await answer(url) : await write(req, url)
    if (body === undefined) return void send(404, { message: 'Not Found' })
    const etag = `"${createHash('sha1').update(JSON.stringify(body)).digest('hex')}"`
    const isKnown = req.headers['if-none-match'] === etag
    if (!isKnown) github.counted += 1
    const limit = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(github.left), 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 3000) }
    if (isKnown) res.writeHead(304, { etag, ...limit }).end()
    else send(200, body, { etag, ...limit })
  })
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve))
  github.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return github
}
