import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Ajv2020, type JSONSchemaType } from 'ajv/dist/2020.js'
import { ApprovalClosedError, NewCommitsError, ReasonNeededError, RetryRefusedError, WrongReplyError, type TaskRunner } from './run/runner.js'
import { waitsFor } from './run/blockers.js'
import type { AddedPastTasks } from './past-tasks.js'
import { SetRefusedError } from './run/past.js'
import { WrongLabelError } from './run/scoring.js'
import { ProblemRefusedError } from './run/grouping.js'
import { MAX_TIMES, type ComparisonLimits } from './comparisons.js'
import type { NewComparison } from './run/comparisons.js'
import type { Reruns } from './run/reruns.js'
import { answerLost, changesOf, leaveChanges, lostIn, releasesIn, answerRelease, takeOverChanges } from './run/plan-changes.js'
import { decideStart, startAlone } from './run/start-alone.js'
import { approvePlan, endPlan, limitPlan, pausePlan, planEvents, planOf, resumePlan } from './run/plans.js'
import { asksOf, missingReleases, PlanRefusedError, startedLabel, ticketWord, type AddedPlan, type FolderFile, type NewTicketPlan, type TicketPlan, type TicketPlanDetails, type TicketPlanSummary } from './plan.js'
import { addTicketFolder } from './sources/folder.js'
import { checkOrder } from './sources/order.js'
import { readFolder } from './sources/read-folder.js'
import { addIssueFile, blockersInFile, namesBlockers } from './sources/markdown.js'
import { SourceDownError } from './sources/source.js'
import type { Intake } from './sources/intake.js'
import { NotNowError } from './sources/schedules.js'
import type { NewTest } from './suggestion-tests.js'
import { kindKey, MAX_ADDED_ROUNDS, type Answer, type TaskDetails, type TaskStore } from './store.js'

const MAX_BODY_BYTES = 1024 * 1024
/** For a whole folder of tickets. */
const MAX_FOLDER_BYTES = 8 * MAX_BODY_BYTES

interface NewTaskBody {
  repo: string
  title: string
  text: string
}

const NEW_TASK: JSONSchemaType<NewTaskBody> = {
  type: 'object',
  required: ['repo', 'title', 'text'],
  additionalProperties: false,
  properties: {
    repo: { type: 'string', minLength: 1 },
    title: { type: 'string', minLength: 1 },
    text: { type: 'string' },
  },
}
const isNewTask = new Ajv2020().compile(NEW_TASK)

interface NewFileBody {
  repo: string
  file: { name: string; text: string }
}

const NEW_FILE: JSONSchemaType<NewFileBody> = {
  type: 'object',
  required: ['repo', 'file'],
  additionalProperties: false,
  properties: {
    repo: { type: 'string', minLength: 1 },
    file: {
      type: 'object',
      required: ['name', 'text'],
      additionalProperties: false,
      properties: { name: { type: 'string', minLength: 1, maxLength: 255 }, text: { type: 'string' } },
    },
  },
}
const isNewFile = new Ajv2020().compile(NEW_FILE)

interface NewLinkBody {
  link: string
}

const NEW_LINK: JSONSchemaType<NewLinkBody> = {
  type: 'object',
  required: ['link'],
  additionalProperties: false,
  properties: { link: { type: 'string', minLength: 1, maxLength: 2000 } },
}
const isNewLink = new Ajv2020().compile(NEW_LINK)

interface NewFolderBody {
  repo: string
  folder: string
  files: FolderFile[]
  path?: string
}

const NEW_FOLDER: JSONSchemaType<NewFolderBody> = {
  type: 'object',
  required: ['repo', 'folder', 'files'],
  additionalProperties: false,
  properties: {
    repo: { type: 'string', minLength: 1 },
    folder: { type: 'string', maxLength: 255 },
    path: { type: 'string', minLength: 1, nullable: true },
    files: {
      type: 'array',
      items: { type: 'object', required: ['name', 'text'], additionalProperties: false, properties: { name: { type: 'string', minLength: 1, maxLength: 1000 }, text: { type: 'string' } } },
    },
  },
}
const isNewFolder = new Ajv2020().compile(NEW_FOLDER)

interface AnswerBody {
  approval: string
  answer: Answer
  note?: string
  picked?: string[]
}

const ANSWER: JSONSchemaType<AnswerBody> = {
  type: 'object',
  required: ['approval', 'answer'],
  additionalProperties: false,
  properties: {
    approval: { type: 'string', minLength: 1 },
    answer: { type: 'string', enum: ['approve', 'revise', 'reject'] },
    note: { type: 'string', nullable: true },
    picked: { type: 'array', nullable: true, items: { type: 'string' } },
  },
}
const isAnswer = new Ajv2020().compile(ANSWER)

interface ReplyBody {
  question: string
  answer: string
}

const REPLY: JSONSchemaType<ReplyBody> = {
  type: 'object',
  required: ['question', 'answer'],
  additionalProperties: false,
  properties: {
    question: { type: 'string', minLength: 1 },
    answer: { type: 'string', pattern: '\\S' },
  },
}
const isReply = new Ajv2020().compile(REPLY)

interface AcceptBody {
  visit: string
  note?: string
}

const ACCEPT: JSONSchemaType<AcceptBody> = {
  type: 'object',
  required: ['visit'],
  additionalProperties: false,
  properties: {
    visit: { type: 'string', minLength: 1 },
    note: { type: 'string', nullable: true },
  },
}
const isAccept = new Ajv2020().compile(ACCEPT)

interface PauseBody {
  source: string
  automation?: string
  paused: boolean
}

interface RetryBody {
  position: number
  note?: string
  rounds?: number
}

interface RoundBody {
  asked: number
  answer: 'approve' | 'revise'
  note?: string
  replies?: { comment: number; reply: string }[]
}

interface ReviewBody {
  approval: string
  answer: 'post' | 'nothing' | 'again'
  opening?: string
  comments?: { index: number; text: string }[]
  note?: string
  seen?: string
}

const REVIEW: JSONSchemaType<ReviewBody> = {
  type: 'object',
  required: ['approval', 'answer'],
  additionalProperties: false,
  properties: {
    approval: { type: 'string', minLength: 1 },
    answer: { type: 'string', enum: ['post', 'nothing', 'again'] },
    opening: { type: 'string', nullable: true },
    comments: {
      type: 'array',
      nullable: true,
      items: { type: 'object', required: ['index', 'text'], additionalProperties: false, properties: { index: { type: 'integer', minimum: 0 }, text: { type: 'string' } } },
    },
    note: { type: 'string', nullable: true },
    seen: { type: 'string', nullable: true },
  },
}
const isReviewAnswer = new Ajv2020().compile(REVIEW)

const ROUND: JSONSchemaType<RoundBody> = {
  type: 'object',
  required: ['asked', 'answer'],
  additionalProperties: false,
  properties: {
    asked: { type: 'integer' },
    answer: { type: 'string', enum: ['approve', 'revise'] },
    note: { type: 'string', nullable: true },
    replies: {
      type: 'array',
      nullable: true,
      items: { type: 'object', required: ['comment', 'reply'], additionalProperties: false, properties: { comment: { type: 'integer' }, reply: { type: 'string', pattern: '\\S' } } },
    },
  },
}
const isRound = new Ajv2020().compile(ROUND)

const RETRY: JSONSchemaType<RetryBody> = {
  type: 'object',
  required: ['position'],
  additionalProperties: false,
  properties: {
    position: { type: 'integer' },
    note: { type: 'string', nullable: true },
    rounds: { type: 'integer', minimum: 1, maximum: MAX_ADDED_ROUNDS, nullable: true },
  },
}
const isRetry = new Ajv2020().compile(RETRY)

const PAUSE: JSONSchemaType<PauseBody> = {
  type: 'object',
  required: ['source', 'paused'],
  additionalProperties: false,
  properties: {
    source: { type: 'string' },
    automation: { type: 'string', nullable: true },
    paused: { type: 'boolean' },
  },
}
const isPause = new Ajv2020().compile(PAUSE)
/** Long enough to say what a version is about. */
const MAX_NAME = 80
const isVersionName = new Ajv2020().compile<{ version: string; name: string }>({ type: 'object', required: ['version', 'name'], additionalProperties: false, properties: { version: { type: 'string' }, name: { type: 'string', maxLength: MAX_NAME } } })
const isSetName = new Ajv2020().compile<{ name: string }>({ type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string' } } })
const areTasks = new Ajv2020().compile<{ tasks: number[] }>({ type: 'object', required: ['tasks'], additionalProperties: false, properties: { tasks: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer' } } } })
const isRerun = new Ajv2020().compile<{ set: number; task: number; folder?: string; version?: string }>({
  type: 'object', required: ['set', 'task'], additionalProperties: false, maxProperties: 3,
  properties: { set: { type: 'integer' }, task: { type: 'integer' }, folder: { type: 'string', minLength: 1 }, version: { type: 'string', minLength: 1 } },
})
const FACTORIES = {
  type: 'array', minItems: 2, maxItems: 2,
  items: { type: 'object', additionalProperties: false, maxProperties: 1, properties: { folder: { type: 'string', minLength: 1 }, version: { type: 'string', minLength: 1 } } },
}
const LIMITS = { type: 'object', required: ['weekly'], additionalProperties: false, properties: { weekly: { type: 'number', exclusiveMinimum: 0, maximum: 1 }, usdPerDay: { type: 'number', exclusiveMinimum: 0 } } }
const isPreview = new Ajv2020().compile<Pick<NewComparison, 'set' | 'setups'>>({ type: 'object', required: ['set', 'setups'], additionalProperties: false, properties: { set: { type: 'integer' }, setups: FACTORIES } })
const isComparison = new Ajv2020().compile<NewComparison>({
  type: 'object', required: ['set', 'setups', 'times', 'limits'], additionalProperties: false,
  properties: { set: { type: 'integer' }, setups: FACTORIES, times: { type: 'integer', minimum: 1, maximum: MAX_TIMES }, limits: LIMITS },
})
const isTest = new Ajv2020().compile<NewTest>({
  type: 'object', required: ['version', 'tasks', 'times', 'limits'], additionalProperties: false,
  properties: { version: { type: 'string' }, tasks: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer' } }, times: { type: 'integer', minimum: 1, maximum: MAX_TIMES }, limits: LIMITS },
})
const isSeen = new Ajv2020().compile<{ from: string; to: string }>({ type: 'object', required: ['from', 'to'], additionalProperties: false, properties: { from: { type: 'string' }, to: { type: 'string' } } })
const isReason = new Ajv2020().compile<{ reason: string }>({ type: 'object', required: ['reason'], additionalProperties: false, properties: { reason: { type: 'string', maxLength: 5000, pattern: '\\S' } } })
const isGoOn = new Ajv2020().compile<{ limits?: ComparisonLimits }>({ type: 'object', additionalProperties: false, properties: { limits: LIMITS } })
const isRunMore = new Ajv2020().compile<{ times: number }>({ type: 'object', required: ['times'], additionalProperties: false, properties: { times: { type: 'integer' } } })
const isTakeOver = new Ajv2020().compile<{ setup: 0 | 1; seen: string }>({ type: 'object', required: ['setup', 'seen'], additionalProperties: false, properties: { setup: { enum: [0, 1] }, seen: { type: 'string' } } })
const isYourLabel = new Ajv2020().compile<{ label: string | null }>({ type: 'object', required: ['label'], additionalProperties: false, properties: { label: { type: ['string', 'null'] } } })
const isNoProblem = new Ajv2020().compile<{ isNone: boolean }>({ type: 'object', required: ['isNone'], additionalProperties: false, properties: { isNone: { type: 'boolean' } } })
const isMove = new Ajv2020({ allowUnionTypes: true }).compile<{ findings: string[]; to: number | string }>({ type: 'object', required: ['findings', 'to'], additionalProperties: false, properties: { findings: { type: 'array', minItems: 1, maxItems: 10_000, items: { type: 'string' } }, to: { type: ['integer', 'string'] } } })
const isEdit = new Ajv2020().compile<{ file: string; text: string }>({ type: 'object', required: ['file', 'text'], additionalProperties: false, properties: { file: { type: 'string', minLength: 1 }, text: { type: 'string', minLength: 1 } } })
const isTicketText = new Ajv2020().compile<{ title: string; text: string }>({ type: 'object', required: ['title', 'text'], additionalProperties: false, properties: { title: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' }, text: { type: 'string', maxLength: 100_000 } } })
const isRunNow = new Ajv2020().compile<{ automation: string }>({ type: 'object', required: ['automation'], additionalProperties: false, properties: { automation: { type: 'string' } } })

export interface ApiAnswer {
  status: number
  body: unknown
}

export interface TaskApi {
  store: TaskStore
  /** Missing until a factory is set up. */
  runner?: TaskRunner
  /** Past tasks that run again. Missing until a factory is set up. */
  reruns?: Reruns
  /** Missing until a factory is set up. */
  intake?: Intake
  /** The most tickets of a folder that starts without your approval. Without this, every one asks. */
  startFoldersUpTo?: number
  /** Whoever uses this Kiln. Saved with each answer. */
  user: string
}

const error = (status: number, message: string): ApiAnswer => ({ status, body: { error: message } })

/** A page on another site can send a form or plain text here without asking the browser first, but not JSON. */
const isJson = (req: IncomingMessage) => /^application\/json\b/i.test(req.headers['content-type'] ?? '')

/** Answers a request under `/api/`. */
export async function handleApi(req: IncomingMessage, pathname: string, { store, runner, reruns, intake, user, startFoldersUpTo }: TaskApi, query = new URLSearchParams()): Promise<ApiAnswer> {
  const [, , collection, idText, action, ...rest] = pathname.split('/')
  if (collection === 'factory' && idText === undefined && req.method === 'GET') return readFactory(runner, (at) => at.factory())
  if (collection === 'workflow' && idText === undefined && req.method === 'GET') return readFactory(runner, (at) => at.workflow())
  if (collection === 'results' && idText === undefined && req.method === 'GET') return { status: 200, body: { tasks: store.finished() } }
  if (collection === 'setbacks' && idText === undefined && req.method === 'GET') return { status: 200, body: { setbacks: store.setbacks() } }
  if (collection === 'problems' && rest.length === 0) return handleProblems(req, idText, action, { runner, user })
  if (collection === 'improvements' && rest.length === 0) return handleImprovements(req, idText, action, { store, runner, reruns, user }, query)
  if (collection === 'versions' && action === undefined) return handleVersions(req, idText, { store, runner }, query)
  if (collection === 'scores' && action === undefined) return handleScores(req, idText, { runner, user })
  if (collection === 'sets' && rest.length === 0) return handleSets(req, idText, action, { store, runner })
  if (collection === 'reruns') {
    if (!reruns) return error(409, NOT_SET_UP)
    if (idText === undefined) return handleReruns(req, reruns)
    // You can look at one as at any task, and stop it. All else would wait for you, or be about GitHub.
    if (action !== undefined && action !== 'changes' && action !== 'activity' && action !== 'cancel') return error(404, 'Not found')
    return handleApi(req, pathname.replace('/reruns/', '/tasks/'), { store: reruns.store, runner: reruns.runner, user }, query)
  }
  if (collection === 'comparisons' && rest.length === 0) return reruns ? handleComparisons(req, idText, action, reruns, query) : error(409, NOT_SET_UP)
  if (collection === 'sources' && idText === undefined && req.method === 'GET') return { status: 200, body: { sources: intake?.status() ?? [] } }
  if (collection === 'automations' && idText === 'pause' && action === undefined && req.method === 'POST') {
    if (!isJson(req)) return error(415, 'Send JSON')
    const body = await readJson(req)
    if (!isPause(body)) return error(400, 'A pause needs "source" and "paused", and maybe "automation"')
    const { source, automation, paused } = body
    if (!intake?.status().some((kind) => kind.name === source && kind.automation?.name === automation)) return error(404, 'There is no such kind of work any more')
    store.pauseKind(kindKey(source, automation), paused)
    runner?.wake()
    return { status: 200, body: { sources: intake.status() } }
  }
  if (collection === 'automations' && idText === 'run' && action === undefined && req.method === 'POST') {
    if (!isJson(req)) return error(415, 'Send JSON')
    const body = await readJson(req)
    if (!isRunNow(body)) return error(400, 'A run needs "automation", the name of a schedule')
    if (!intake) return error(409, NOT_SET_UP)
    try {
      intake.runNow(body.automation)
    } catch (err) {
      if (err instanceof NotNowError) return error(409, err.message)
      throw err
    }
    return { status: 200, body: { sources: intake.status() } }
  }
  if (collection === 'setup' && idText === undefined && req.method === 'GET') return { status: 200, body: { problems: runner?.setupProblems ?? [] } }
  if (collection === 'limits' && idText === undefined && req.method === 'GET') return { status: 200, body: runner?.planLimits() ?? { windows: [] } }
  if (collection === 'limits' && idText === 'go-on' && action === undefined && req.method === 'POST') {
    if (!isJson(req)) return error(415, 'Send JSON')
    if (!runner) return error(409, NOT_SET_UP)
    return runner.goOn() ? { status: 200, body: runner.planLimits() } : error(409, 'Nothing is paused')
  }
  if (collection === 'plans' && rest.length === 0) return handlePlans(req, idText, action, { store, runner, user, startFoldersUpTo })
  if (collection !== 'tasks' || rest.length > 0) return error(404, 'Not found')

  if (req.method === 'POST') {
    if (!isJson(req)) return error(415, 'Send JSON')
  } else if (req.method !== 'GET') return error(405, 'Method not allowed')

  if (idText === undefined) {
    return req.method === 'GET' ? { status: 200, body: { tasks: store.list().map((task) => store.summary(task)) } } : addTask(await readJson(req), { store, runner, intake, user })
  }

  const task = /^\d{1,15}$/.test(idText) ? store.get(Number(idText)) : undefined
  if (!task) return error(404, `There is no task ${idText}`)
  if (action === undefined && req.method === 'GET') {
    const plan = planOf(task, store.plans())
    const details: TaskDetails = { task, history: store.history(task.id), stages: runner?.stagesOf(task) ?? [], round: runner?.roundOf(task), record: store.recordOf(task.id), help: runner?.helpFor(task), waitsFor: waitsFor(task, (key) => store.byKey(key), plan && missingReleases(plan, task.dedupeKey)) }
    const picked = details.history.flatMap((entry) => (entry.type === 'approval.answered' ? (entry.suggested?.picked ?? []) : []))
    if (picked.length > 0) details.taskIds = Object.fromEntries(picked.flatMap(({ key }) => { const made = store.byKey(key); return made ? [[key, made.id]] : [] }))
    return { status: 200, body: details }
  }
  if (action === 'changes' && req.method === 'GET') {
    if (!runner) return error(409, NOT_SET_UP)
    const file = query.get('file')
    const round = query.has('round') ? Number(query.get('round')) : undefined
    if (file === null) return { status: 200, body: await runner.changesOf(task, round) }
    const diff = await runner.diffOf(task, file, round)
    return diff ? { status: 200, body: diff } : error(404, `Task ${task.id} didn't change ${file}`)
  }
  if (action === 'activity' && req.method === 'GET') {
    if (!runner) return error(409, NOT_SET_UP)
    const visit = query.get('visit') ?? ''
    const activity = runner.activityOf(task, visit)
    return activity ? { status: 200, body: activity } : error(404, `Task ${task.id} has no visit ${visit}`)
  }
  if (action === 'main' && req.method === 'GET') {
    if (!runner) return error(409, NOT_SET_UP)
    return { status: 200, body: { news: await runner.mainNews(task) } }
  }
  if (action === 'pull-request' && req.method === 'GET') {
    return runner ? { status: 200, body: runner.followInfo(task) } : error(409, NOT_SET_UP)
  }
  if (action === 'cancel' && req.method === 'POST') {
    if (!runner) return error(409, NOT_SET_UP)
    if (await runner.cancel(task.id)) return { status: 200, body: { task: store.get(task.id) } }
    return error(409, `Task ${task.id} is already ${store.get(task.id)?.state}`)
  }
  if (action === 'put-aside' && req.method === 'POST') {
    if (!runner) return error(409, NOT_SET_UP)
    if (runner.putAside(task.id, user)) return { status: 200, body: { task: store.get(task.id) } }
    return error(409, `Task ${task.id} doesn't wait with a verdict on an update`)
  }
  if (action === 'take-over' && req.method === 'POST') {
    if (!runner) return error(409, NOT_SET_UP)
    if (await runner.takeOver(task.id, user)) return { status: 200, body: { task: store.get(task.id) } }
    return error(409, `Task ${task.id} has no open pull request to take over`)
  }
  if (action === 'hand-back' && req.method === 'POST') {
    if (!runner) return error(409, NOT_SET_UP)
    if (runner.handBack(task.id, user)) return { status: 200, body: { task: store.get(task.id) } }
    return error(409, `You haven't taken over the pull request of task ${task.id}`)
  }
  if (action === 'undone' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    const { excused } = (body ?? {}) as { excused?: unknown }
    if (typeof excused !== 'boolean') return error(400, "Say in \"excused\" whether it wasn't Kiln's fault: true or false")
    if (!runner) return error(409, NOT_SET_UP)
    if (runner.excuse(task.id, user, excused)) return { status: 200, body: { task: store.get(task.id) } }
    return error(409, `The work of task ${task.id} wasn't undone`)
  }
  if (action === 'ready' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    const { ready } = (body ?? {}) as { ready?: unknown }
    if (typeof ready !== 'boolean') return error(400, 'Say in "ready" whether the pull request is ready for review: true or false')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      await runner.answerReady(task.id, { isReady: ready, by: user })
    } catch (err) {
      // GitHub can refuse it, or be down.
      return error(409, err instanceof Error ? err.message : String(err))
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  if (action === 'pull-news' && req.method === 'GET') {
    if (!runner) return error(409, NOT_SET_UP)
    try {
      return { status: 200, body: { news: await runner.pullNews(task) } }
    } catch (err) {
      return error(502, err instanceof Error ? err.message : String(err))
    }
  }
  if (action === 'review' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!isReviewAnswer(body)) return error(400, 'A review needs "approval" and "answer" ("post", "nothing" or "again"), and maybe "opening", "note", "seen" and "comments", each with "index" and "text"')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      await runner.answerReview(task.id, { ...body, by: user })
    } catch (err) {
      if (err instanceof WrongReplyError) return error(400, err.message)
      if (err instanceof ApprovalClosedError || err instanceof NewCommitsError) return error(409, err.message)
      return error(502, err instanceof Error ? err.message : String(err))
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  if (action === 'round' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!isRound(body)) return error(400, 'Answering a round needs "asked", "answer" ("approve" or "revise"), and maybe "note" and "replies", each with "comment" and "reply"')
    const note = body.note?.trim() || undefined
    if (body.answer === 'revise' && !note) return error(400, 'Say in "note" what should change')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      runner.answerRound(task.id, { asked: body.asked, answer: body.answer, by: user, note, replies: body.replies ?? undefined })
    } catch (err) {
      if (err instanceof WrongReplyError) return error(400, err.message)
      if (err instanceof ApprovalClosedError) return error(409, err.message)
      throw err
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  if (action === 'answer' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!isAnswer(body)) return error(400, 'An answer needs "approval", "answer" ("approve", "revise" or "reject") and maybe "note"')
    const note = body.note?.trim() || undefined
    if (body.answer !== 'approve' && !note) return error(400, 'Say why in "note" when you reject or send back')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      runner.answer(task.id, { approval: body.approval, answer: body.answer, by: user, note, picked: body.picked ?? undefined })
    } catch (err) {
      if (err instanceof ReasonNeededError) return error(400, err.message)
      if (err instanceof ApprovalClosedError) return error(409, err.message)
      throw err
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  if (action === 'reply' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!isReply(body)) return error(400, 'A reply needs the "question", named by the visit that asked, and your "answer"')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      runner.reply(task.id, { question: body.question, answer: body.answer.trim(), by: user })
    } catch (err) {
      if (err instanceof ApprovalClosedError) return error(409, err.message)
      throw err
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  if (action === 'accept-ticket' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!isAccept(body)) return error(400, 'Sending a ticket on needs the "visit" that checked it, and maybe "note"')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      runner.acceptTicket(task.id, { visit: body.visit, by: user, note: body.note?.trim() || undefined })
    } catch (err) {
      if (err instanceof ApprovalClosedError) return error(409, err.message)
      throw err
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  if (action === 'retry' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!isRetry(body)) return error(400, `A retry needs the task's "position", and maybe "note" and "rounds" (1 to ${MAX_ADDED_ROUNDS})`)
    if (!runner) return error(409, NOT_SET_UP)
    try {
      runner.retry(task.id, { position: body.position, by: user, note: body.note?.trim() || undefined, rounds: body.rounds ?? undefined })
    } catch (err) {
      if (err instanceof RetryRefusedError) return error(409, err.message)
      throw err
    }
    return { status: 200, body: { task: store.get(task.id) } }
  }
  return error(404, 'Not found')
}

const NOT_SET_UP = 'No factory is set up. Add its folder to config.json in the Kiln home folder, then restart Kiln'

function readFactory(runner: TaskRunner | undefined, read: (runner: TaskRunner) => unknown): ApiAnswer {
  if (!runner) return error(409, NOT_SET_UP)
  try {
    return { status: 200, body: read(runner) }
  } catch (err) {
    return error(422, err instanceof Error ? err.message : String(err))
  }
}

/** The versions of the factory: all of them, what changed between two, and what you call one. */
async function handleVersions(req: IncomingMessage, what: string | undefined, { store, runner }: Pick<TaskApi, 'store' | 'runner'>, query: URLSearchParams): Promise<ApiAnswer> {
  if (!runner) return error(409, NOT_SET_UP)
  if (what === undefined && req.method === 'GET') return { status: 200, body: { versions: runner.versions() } }
  if (what === 'change' && req.method === 'GET') {
    const from = query.get('from') ?? ''
    const to = query.get('to') ?? ''
    const file = query.get('file')
    const found = file === null ? await runner.versionChange(from, to) : await runner.versionDiff(from, to, file)
    return found ? { status: 200, body: found } : error(404, file === null ? 'Kiln has no copy of one of these versions' : `${file} is the same in both versions`)
  }
  if (what === 'name' && req.method === 'POST') {
    if (!isJson(req)) return error(415, 'Send JSON')
    const body = await readJson(req)
    if (!isVersionName(body)) return error(400, `A name needs "version" and "name", which has at most ${MAX_NAME} characters`)
    if (!runner.versions().some(({ version }) => version === body.version)) return error(404, `There is no version ${body.version}`)
    store.nameFactory(body.version, body.name.trim())
    return { status: 200, body: { versions: runner.versions() } }
  }
  return error(404, 'Not found')
}

/** What agents said about finished work, and what you say to that. */
async function handleScores(req: IncomingMessage, idText: string | undefined, { runner, user }: Pick<TaskApi, 'runner' | 'user'>): Promise<ApiAnswer> {
  if (!runner) return error(409, NOT_SET_UP)
  const { scoring } = runner
  if (idText === undefined && req.method === 'GET') return { status: 200, body: scoring.now() }
  if (idText === undefined || req.method !== 'POST') return error(405, 'Method not allowed')
  if (!isJson(req)) return error(415, 'Send JSON')
  const body = await readJson(req)
  if (body instanceof BadBody) return body.answer
  if (!isYourLabel(body)) return error(400, 'Say in "label" what fits the work, or null to take that back')
  try {
    return scoring.correct(/^\d{1,15}$/.test(idText) ? Number(idText) : NaN, body.label ?? undefined, user) ? { status: 200, body: scoring.now() } : error(404, `There is no score ${idText}`)
  } catch (err) {
    if (err instanceof WrongLabelError) return error(409, err.message)
    throw err
  }
}

/** What goes wrong again and again. Every answer to a change has all problems as they are then. */
async function handleProblems(req: IncomingMessage, idText: string | undefined, action: string | undefined, { runner, user }: Pick<TaskApi, 'runner' | 'user'>): Promise<ApiAnswer> {
  if (!runner) return error(409, NOT_SET_UP)
  const { grouping, improving } = runner
  const now = () => ({ ...grouping.now(), taken: improving.taken() })
  if (idText === undefined && req.method === 'GET') return { status: 200, body: now() }
  const id = idText !== undefined && /^\d{1,15}$/.test(idText) ? Number(idText) : NaN
  if (idText !== undefined && action === undefined && req.method === 'GET') {
    const details = grouping.details(id)
    const improvement = await improving.of(id)
    return details ? { status: 200, body: { ...details, ...(improvement ? { improvement, earlier: await improving.earlier(id) } : {}) } } : error(404, `There is no problem ${idText}`)
  }
  if (idText === undefined || req.method !== 'POST') return error(405, 'Method not allowed')
  if (!isJson(req)) return error(415, 'Send JSON')
  const body = await readJson(req)
  if (body instanceof BadBody) return body.answer
  try {
    if (idText === 'group' && action === undefined) {
      grouping.start(user)
      return { status: 200, body: now() }
    }
    if (grouping.details(id) === undefined) return error(404, `There is no problem ${idText}`)
    if (action === 'name') {
      if (!isSetName(body)) return error(400, 'A problem needs "name"')
      grouping.rename(id, body.name)
      return { status: 200, body: now() }
    }
    if (action === 'none') {
      if (!isNoProblem(body)) return error(400, 'Say in "isNone", with true or false, whether it is no problem')
      grouping.setNone(id, body.isNone, user)
      return { status: 200, body: now() }
    }
    if (action === 'move') {
      if (!isMove(body)) return error(400, 'A move needs "findings", their keys, and "to", the number of a problem or the name of a new one')
      return { status: 200, body: { to: grouping.move(id, body.findings, body.to, user), ...now() } }
    }
    if (action === 'suggest') {
      improving.start(id, user)
      return { status: 200, body: now() }
    }
    return error(404, 'Not found')
  } catch (err) {
    if (err instanceof ProblemRefusedError) return error(409, err.message)
    throw err
  }
}

/** The changes to your factory that agents suggested. What there is against a problem comes with the problem. */
async function handleImprovements(req: IncomingMessage, idText: string | undefined, action: string | undefined, { store, runner, reruns, user }: Pick<TaskApi, 'store' | 'runner' | 'reruns' | 'user'>, query: URLSearchParams): Promise<ApiAnswer> {
  if (!runner) return error(409, NOT_SET_UP)
  const { improving } = runner
  if (idText === undefined && req.method === 'GET') return { status: 200, body: { waiting: reruns?.tests.waiting() ?? [] } }
  const id = /^\d{1,15}$/.test(idText ?? '') ? Number(idText) : NaN
  const improvement = store.improvements().find((one) => one.id === id)
  if (!improvement) return error(404, `There is no suggestion ${idText}`)
  if (action === 'diff' && req.method === 'GET') {
    const file = query.get('file') ?? ''
    const diff = await improving.diffOf(query.get('from') ?? '', query.get('to') ?? '', file)
    return diff ? { status: 200, body: diff } : error(404, `The suggestion doesn't change ${file}`)
  }
  if (action === 'test' && !reruns) return error(409, NOT_SET_UP)
  if (action === 'test' && req.method === 'GET') {
    try {
      return { status: 200, body: reruns!.tests.plan(id) }
    } catch (err) {
      if (err instanceof SetRefusedError) return error(409, err.message)
      throw err
    }
  }
  if (req.method !== 'POST') return error(405, 'Method not allowed')
  if (!isJson(req)) return error(415, 'Send JSON')
  const body = await readJson(req)
  if (body instanceof BadBody) return body.answer
  try {
    if (action === 'test') {
      if (!isTest(body)) return error(400, `A test needs "version", "tasks" (their numbers), "times" (1 to ${MAX_TIMES}) and "limits" with "weekly" (above 0, up to 1) and maybe "usdPerDay"`)
      return { status: 201, body: { id: await reruns!.tests.start(id, body) } }
    }
    if (action === 'take-over') {
      if (!isSeen(body)) return error(400, 'Say in "from" and "to" which difference you looked at')
      await improving.takeOver(id, body, user)
      reruns?.tests.stop(id)
      runner.wake()
      return { status: 200, body: await improving.of(improvement.problem) }
    }
    if (action === 'take-out') {
      if (!isSeen(body)) return error(400, 'Say in "from" and "to" which difference you looked at')
      await improving.takeOut(id, body, user)
      runner.wake()
      return { status: 200, body: await improving.of(improvement.problem) }
    }
    if (action === 'decline') {
      if (!isReason(body)) return error(400, 'Say in "reason" why not')
      improving.decline(id, body.reason.trim(), user)
      reruns?.tests.stop(id)
      return { status: 200, body: await improving.of(improvement.problem) }
    }
    if (action === 'edit') {
      if (!isEdit(body)) return error(400, 'An edit needs "file" and "text"')
      improving.edit(id, body.file, body.text, user)
      return { status: 200, body: await improving.of(improvement.problem) }
    }
    if (action === 'task') {
      if (!isTicketText(body)) return error(400, 'A task needs "title" and "text"')
      const ticket = improving.ticketOf(id)
      let workflow: string
      try {
        workflow = runner.factoryFor(ticket.repo).name
      } catch (err) {
        return error(422, err instanceof Error ? err.message : String(err))
      }
      // The key keeps two quick presses from making two.
      const { task } = store.add({ ...body, repo: ticket.repo, source: 'manual', dedupeKey: `manual:improvement-${id}`, workflow })
      store.changeImprovement(id, { ticket: { ...ticket, ...body, task: task.id } })
      runner.wake()
      return { status: 200, body: await improving.of(improvement.problem) }
    }
    return error(404, 'Not found')
  } catch (err) {
    if (err instanceof ProblemRefusedError || err instanceof SetRefusedError) return error(409, err.message)
    throw err
  }
}

/** Your sets of finished tasks. Every answer has all of them, as they are then. */
async function handleSets(req: IncomingMessage, idText: string | undefined, action: string | undefined, { store, runner }: Pick<TaskApi, 'store' | 'runner'>): Promise<ApiAnswer> {
  if (!runner) return error(409, NOT_SET_UP)
  const { past } = runner
  const answer = async (refused: AddedPastTasks['refused'] = []): Promise<ApiAnswer> => ({ status: 200, body: { sets: await past.list(), refused } satisfies AddedPastTasks })
  if (idText === undefined && req.method === 'GET') return answer()
  if (req.method !== 'POST') return error(405, 'Method not allowed')
  if (!isJson(req)) return error(415, 'Send JSON')
  const body = await readJson(req)
  if (body instanceof BadBody) return body.answer
  try {
    if (idText === undefined) {
      if (!isSetName(body)) return error(400, 'A set needs "name"')
      past.create(body.name)
      return await answer()
    }
    const id = /^\d{1,15}$/.test(idText) ? Number(idText) : NaN
    if (!store.sets().some((set) => set.id === id)) return error(404, `There is no set ${idText}`)
    if (action === 'name') {
      if (!isSetName(body)) return error(400, 'A set needs "name"')
      past.rename(id, body.name)
      return await answer()
    }
    if (action === 'add' || action === 'take-out') {
      if (!areTasks(body)) return error(400, 'Say in "tasks" which ones, by their numbers, at most 100 at once')
      if (action === 'add') return await answer(await past.add(id, body.tasks))
      for (const task of body.tasks) await past.takeOut(id, task)
      return await answer()
    }
    if (action === 'remove') {
      await past.remove(id)
      return await answer()
    }
  } catch (err) {
    if (err instanceof SetRefusedError) return error(409, err.message)
    throw err
  }
  return error(404, 'Not found')
}

/** The past tasks that ran again, and has one do so. */
async function handleReruns(req: IncomingMessage, reruns: Reruns): Promise<ApiAnswer> {
  if (req.method === 'GET') return { status: 200, body: { reruns: reruns.list() } }
  if (req.method !== 'POST') return error(405, 'Method not allowed')
  if (!isJson(req)) return error(415, 'Send JSON')
  const body = await readJson(req)
  if (body instanceof BadBody) return body.answer
  if (!isRerun(body)) return error(400, 'Say in "set" and "task" what to run, by their numbers, and maybe on which factory: its "folder" or a "version" of yours')
  try {
    const { id } = await reruns.add(body.set, body.task, body)
    return { status: 201, body: { id } }
  } catch (err) {
    if (err instanceof SetRefusedError) return error(409, err.message)
    throw err
  }
}

/** Two factories that do the same tasks. Every answer to a change has all comparisons, as they are then. */
async function handleComparisons(req: IncomingMessage, idText: string | undefined, action: string | undefined, { comparisons, runner }: Reruns, query: URLSearchParams): Promise<ApiAnswer> {
  const answer = (): ApiAnswer => ({ status: 200, body: { comparisons: comparisons.list() } })
  if (idText === undefined && req.method === 'GET') return answer()
  if (idText === 'diff' && action === undefined && req.method === 'GET') {
    const file = query.get('file') ?? ''
    const found = await runner.versionDiff(query.get('from') ?? '', query.get('to') ?? '', file)
    return found ? { status: 200, body: found } : error(404, `${file} is the same in both`)
  }
  const id = /^\d{1,15}$/.test(idText ?? '') ? Number(idText) : NaN
  const missing = error(404, `There is no comparison ${idText}`)
  if (action === 'take-over' && req.method === 'GET') {
    try {
      const found = await comparisons.lookAtTakeOver(id, query.get('setup') === '1' ? 1 : 0)
      return found ? { status: 200, body: found } : missing
    } catch (err) {
      if (err instanceof SetRefusedError) return error(409, err.message)
      throw err
    }
  }
  if (req.method !== 'POST') return error(405, 'Method not allowed')
  if (!isJson(req)) return error(415, 'Send JSON')
  const body = await readJson(req)
  if (body instanceof BadBody) return body.answer
  try {
    if (idText === undefined) {
      if (!isComparison(body)) return error(400, `A comparison needs "set", two "setups" (each a "folder" or a "version" of your factory, or {} for yours as it is now), "times" (1 to ${MAX_TIMES}) and "limits" with "weekly" (above 0, up to 1) and maybe "usdPerDay"`)
      return { status: 201, body: { id: await comparisons.add(body) } }
    }
    if (idText === 'preview' && action === undefined) {
      if (!isPreview(body)) return error(400, 'Say in "set" which tasks, and in "setups" on which two factories')
      return { status: 200, body: await comparisons.preview(body.set, body.setups) }
    }
    if (action === 'stop') return comparisons.stop(id) ? answer() : missing
    if (action === 'go-on') {
      if (!isGoOn(body)) return error(400, 'Say at most "limits", with "weekly" (above 0, up to 1) and maybe "usdPerDay"')
      return comparisons.goOn(id, body.limits) ? answer() : missing
    }
    if (action === 'run-more') {
      if (!isRunMore(body)) return error(400, 'Say in "times" how often each task is to run on each factory')
      return comparisons.runMore(id, body.times) ? answer() : missing
    }
    if (action === 'take-over') {
      if (!isTakeOver(body)) return error(400, 'Say in "setup" which of the two (0 or 1), and in "seen" the version of your factory that you compared it with')
      return (await comparisons.takeOver(id, body.setup, body.seen)) ? answer() : missing
    }
  } catch (err) {
    if (err instanceof SetRefusedError) return error(409, err.message)
    throw err
  }
  return error(404, 'Not found')
}

async function handlePlans(req: IncomingMessage, id: string | undefined, action: string | undefined, { store, runner, user, startFoldersUpTo }: TaskApi): Promise<ApiAnswer> {
  if (req.method !== 'GET' && req.method !== 'POST') return error(405, 'Method not allowed')
  if (req.method === 'POST' && !isJson(req)) return error(415, 'Send JSON')
  if (id === undefined) {
    if (req.method === 'POST') return addPlan(await readJson(req, MAX_FOLDER_BYTES), store, runner, startFoldersUpTo)
    const plans = store.plans().map((plan): TicketPlanSummary => {
      const { id, repo, title, createdAt, updatedAt, tickets } = plan
      return { id, repo, title, createdAt, updatedAt, tickets: tickets.length, isApproved: plan.approved !== undefined, isPaused: plan.paused !== undefined, isEnded: plan.ended !== undefined, startsAlone: plan.start === 'alone', startedAlone: plan.approved?.byItself && !plan.isStartSeen ? plan.approved.at : undefined, taskIds: plan.approved ? plan.tickets.flatMap(({ key }) => store.byKey(key)?.id ?? []) : [], asks: asksOf(plan, checkOrder(plan, store), { lost: lostIn(plan, store), releases: releasesIn(plan, store) }) }
    })
    return { status: 200, body: { plans } }
  }

  const plan = /^\d{1,15}$/.test(id) ? store.plan(Number(id)) : undefined
  if (!plan) return error(404, `There is no plan ${id}`)
  if (action === undefined && req.method === 'GET') return { status: 200, body: planDetails(plan, store, runner) }
  if (action === 'check' && req.method === 'POST') {
    if (plan.source) return error(409, 'Kiln looks at the issues of this plan by itself, about once a minute')
    if (!plan.path) return error(409, 'Kiln only got the files of this folder, not where it is. Add the folder again')
    try {
      const added = addTicketFolder(plan.repo, readFolder(plan.path), store, { id: plan.id, repositories: runner?.factory().repositories })
      const { plan: now } = runner ? startIfClear(added, store, runner, startFoldersUpTo) : added
      runner?.wake()
      return { status: 200, body: planDetails(now, store, runner) }
    } catch (err) {
      const isGone = (err as NodeJS.ErrnoException).code === 'ENOENT'
      return error(422, isGone ? `There is no folder ${plan.path} any more` : err instanceof Error ? err.message : String(err))
    }
  }
  if (action === 'waits-for-nothing' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    const { ticket, is } = (body ?? {}) as { ticket?: unknown; is?: unknown }
    if (typeof ticket !== 'string' || typeof is !== 'boolean') return error(400, 'Say in "ticket" which one, by its key, and in "is" whether it waits for nothing: true or false')
    // For a plan that runs, this is about what its files say now.
    const said = plan.next ?? plan
    const found = said.tickets.find(({ key }) => key === ticket)
    if (!found) return error(404, `Plan ${plan.id} has no such ticket`)
    if (plan.approved && !plan.next) return error(409, startedLabel(plan.approved))
    if (found.refused) return error(409, `${found.file}: ${found.refused}`)
    if (is && (found.linked || namesBlockers(found.text))) return error(409, `${found.file} says itself what it waits for. Change the ${ticketWord(plan)}`)
    const others = (said.waitsForNothing ?? []).filter((key) => key !== ticket)
    const waitsForNothing = is ? [...others, ticket] : others
    const change = plan.next ? { next: { ...plan.next, waitsForNothing } } : { waitsForNothing }
    return { status: 200, body: planDetails(store.changePlan(plan.id, { ...contentOf(plan), ...change }), store, runner) }
  }
  if (action === 'seen' && req.method === 'POST') {
    store.notePlan(plan.id, { isStartSeen: true })
    return { status: 200, body: planDetails(store.plan(plan.id) ?? plan, store, runner) }
  }
  if (action === 'later' && req.method === 'POST') {
    if (plan.approved) return error(409, startedLabel(plan.approved))
    return { status: 200, body: planDetails(store.changePlan(plan.id, { ...contentOf(plan), later: true, start: LOOK_FIRST }), store, runner) }
  }
  if ((action === 'pause' || action === 'go-on' || action === 'end' || action === 'limit') && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    try {
      if (action === 'limit') {
        const { usd } = (body ?? {}) as { usd?: unknown }
        if (usd !== null && !isLimit(usd)) return error(400, LIMIT_HELP)
        limitPlan(plan.id, usd ?? undefined, user, store)
      } else ({ pause: pausePlan, 'go-on': resumePlan, end: endPlan })[action](plan.id, user, store)
      runner?.wake()
      return { status: 200, body: planDetails(store.plan(plan.id) ?? plan, store, runner) }
    } catch (err) {
      if (err instanceof PlanRefusedError) return error(409, err.message)
      throw err
    }
  }
  if ((action === 'take-over' || action === 'leave-changes' || action === 'lost' || action === 'released') && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    if (!runner) return error(409, NOT_SET_UP)
    const { seen, blocker, answer, version } = (body ?? {}) as { seen?: unknown; blocker?: unknown; answer?: unknown; version?: unknown }
    try {
      if (action === 'take-over') {
        if (typeof seen !== 'string') return error(400, 'Say in "seen" which change you take over: the "at" of its "next"')
        takeOverChanges(plan.id, { seen, by: user }, { store, runner })
      } else if (action === 'lost') {
        if (typeof blocker !== 'string' || (answer !== 'go on' && answer !== 'cancel')) return error(400, 'Say in "blocker" which one, by its key, and in "answer" either "go on" or "cancel"')
        answerLost(plan.id, { blocker, answer, by: user }, { store, runner })
      } else if (action === 'released') {
        if (typeof blocker !== 'string' || (version !== undefined && (typeof version !== 'string' || version.length > 200))) return error(400, 'Say in "blocker" what the release is of, by its key, and in "version" which one it is, in at most 200 characters, or leave that out')
        answerRelease(plan.id, { blocker, version, by: user }, { store, runner })
      } else {
        leaveChanges(plan.id, user, store)
        runner.wake()
      }
      return { status: 200, body: planDetails(store.plan(plan.id) ?? plan, store, runner) }
    } catch (err) {
      return error(err instanceof PlanRefusedError ? 409 : 422, err instanceof Error ? err.message : String(err))
    }
  }
  if (action === 'check-tickets' && req.method === 'POST') {
    if (!runner) return error(409, NOT_SET_UP)
    try {
      runner.checkTickets(plan)
      store.notePlan(plan.id, { start: LOOK_FIRST })
      return { status: 200, body: planDetails(store.plan(plan.id) ?? plan, store, runner) }
    } catch (err) {
      return error(err instanceof PlanRefusedError ? 409 : 422, err instanceof Error ? err.message : String(err))
    }
  }
  if (action === 'approve' && req.method === 'POST') {
    const body = await readJson(req)
    if (body instanceof BadBody) return body.answer
    const { seen, spendLimit } = (body ?? {}) as { seen?: unknown; spendLimit?: unknown }
    if (spendLimit !== undefined && !isLimit(spendLimit)) return error(400, LIMIT_HELP)
    if (typeof seen !== 'string') return error(400, 'Say in "seen" which version of the plan you approve: its "updatedAt"')
    if (!runner) return error(409, NOT_SET_UP)
    try {
      return { status: 200, body: planDetails(approvePlan(plan.id, { seen, by: user, spendLimit }, { store, runner }), store, runner) }
    } catch (err) {
      return error(err instanceof PlanRefusedError ? 409 : 422, err instanceof Error ? err.message : String(err))
    }
  }
  if (action === 'remove' && req.method === 'POST') {
    if (plan.source && !plan.source.isGone) return error(409, `Kiln would add it again. Close ${plan.source.key} or take your label off it${plan.approved ? ', then remove the plan' : ', and the plan goes by itself'}`)
    store.removePlan(plan.id)
    // Stops agents that still read its tickets.
    runner?.wake()
    return { status: 200, body: {} }
  }
  return error(404, 'Not found')
}

/** From here on, only you start it. */
const LOOK_FIRST = { asks: 'You wanted to look at it first.', byYou: true } as const

const isLimit = (usd: unknown): usd is number => typeof usd === 'number' && Number.isFinite(usd) && usd > 0
const LIMIT_HELP = 'A spending limit is a number of dollars above 0'

const contentOf = ({ id: _, createdAt: __, updatedAt: ___, ...content }: TicketPlan): NewTicketPlan => content

function planDetails(plan: TicketPlan, store: TaskStore, runner: TaskRunner | undefined): TicketPlanDetails {
  const tasks: TicketPlanDetails['tasks'] = {}
  for (const key of new Set(plan.tickets.flatMap((ticket) => [ticket.key, ...ticket.blockedBy]))) {
    const task = store.byKey(key)
    if (!task) continue
    const { id, title, state, reason, pullRequest, turn } = store.summary(task)
    tasks[key] = { id, title, state, reason, pullRequest, turn }
  }
  const said = Object.fromEntries(plan.tickets.map(({ key, text, linked = [] }) => [key, [...linked, ...blockersInFile(text)]]))
  return { plan, order: checkOrder(plan, store), tasks, said, atOnce: runner?.tasksAtOnce, usage: store.planUsage(plan), changes: changesOf(plan, store), lost: lostIn(plan, store), releases: releasesIn(plan, store), events: plan.approved ? planEvents(plan, store) : [], canCheck: runner?.canCheckTickets(plan) ?? false }
}

/** Starts a folder's plan that needs nobody's look. Its files are handed over all at once, so there is nothing to wait for. */
function startIfClear(added: AddedPlan, store: TaskStore, runner: TaskRunner, upTo: number | undefined): AddedPlan {
  // One that already waited for you when you allowed this goes on waiting.
  if (added.result === 'already added') return added
  const plan = decideStart(added.plan, { upTo }, store)
  return { ...added, plan: plan.start === 'alone' ? startAlone(plan, { store, runner }) : plan }
}

function addPlan(body: unknown, store: TaskStore, runner: TaskRunner | undefined, startUpTo: number | undefined): ApiAnswer {
  if (body instanceof BadBody) return body.answer
  if (!isNewFolder(body)) return error(400, 'A plan needs "repo", the name of its "folder", and "files", each with "name" and "text"')
  if (!runner) return error(409, NOT_SET_UP)
  try {
    // Throws when the factory doesn't have the repository.
    runner.factoryFor(body.repo)
    const added = startIfClear(addTicketFolder(body.repo, { name: body.folder, files: body.files, path: body.path ?? undefined }, store, { repositories: runner.factory().repositories }), store, runner, startUpTo)
    // Stops agents that read what a ticket said before.
    runner.wake()
    return { status: added.result === 'added' ? 201 : 200, body: added }
  } catch (err) {
    return error(422, err instanceof Error ? err.message : String(err))
  }
}

async function addTask(body: unknown, { store, runner, intake }: TaskApi): Promise<ApiAnswer> {
  if (body instanceof BadBody) return body.answer
  if (isNewLink(body)) {
    if (!runner || !intake) return error(409, NOT_SET_UP)
    try {
      const added = await intake.handOver(body.link)
      return { status: added.result === 'added' ? 201 : 200, body: added }
    } catch (err) {
      return error(err instanceof SourceDownError ? 503 : 422, err instanceof Error ? err.message : String(err))
    }
  }
  const isFile = isNewFile(body)
  if (!isFile && !isNewTask(body)) return error(400, 'A task needs "repo", "title" and "text", or "repo" and a "file" with its "name" and "text", or the "link" of a pull request')
  if (!runner) return error(409, NOT_SET_UP)

  let workflow: string
  try {
    if (isFile) {
      const added = addIssueFile(body.repo, body.file, { store, runner })
      return { status: added.result === 'added' ? 201 : 200, body: added }
    }
    workflow = runner.factoryFor(body.repo).name
  } catch (err) {
    return error(422, err instanceof Error ? err.message : String(err))
  }
  const { task } = store.add({ ...body, source: 'manual', dedupeKey: `manual:${randomUUID()}`, workflow })
  runner.wake()
  return { status: 201, body: { task: store.get(task.id) } }
}

/**
 * Sends every task, then the ones that change, as server-sent events. Each
 * message is a list of summaries. A page that lost its connection starts
 * again with every task, so it can't miss a change.
 */
export function streamTasks(res: ServerResponse, store: TaskStore): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  let position = 0
  let liveSent = new Map<number, unknown>()
  const send = () => {
    const changed = store.changedSince(position)
    position = changed.at(-1)?.position ?? position
    // Checks that start or end aren't in the history, so they don't move the position.
    const live = new Map(store.liveTasks())
    for (const id of new Set([...liveSent.keys(), ...live.keys()])) {
      const task = live.get(id) !== liveSent.get(id) && !changed.some((other) => other.id === id) ? store.get(id) : undefined
      if (task) changed.push(task)
    }
    liveSent = live
    res.write(`data: ${JSON.stringify(changed.map((task) => store.summary(task)))}\n\n`)
  }
  send()
  res.on('close', store.onChange(send))
}

class BadBody {
  constructor(readonly answer: ApiAnswer) {}
}

async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= maxBytes) chunks.push(chunk)
  }
  if (size > maxBytes) return new BadBody(error(413, 'That is too long'))
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    return new BadBody(error(400, "That isn't valid JSON"))
  }
}
