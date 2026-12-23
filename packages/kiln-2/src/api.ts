import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { Ajv2020, type JSONSchemaType } from 'ajv/dist/2020.js'
import type { TaskRunner } from './run/runner.js'
import type { TaskStore } from './store.js'

const MAX_BODY_BYTES = 1024 * 1024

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

export interface ApiAnswer {
  status: number
  body: unknown
}

export interface TaskApi {
  store: TaskStore
  /** Missing until a factory is set up. */
  runner?: TaskRunner
}

const error = (status: number, message: string): ApiAnswer => ({ status, body: { error: message } })

/** Answers a request under `/api/`. */
export async function handleApi(req: IncomingMessage, pathname: string, { store, runner }: TaskApi): Promise<ApiAnswer> {
  const [, , collection, idText, action, ...rest] = pathname.split('/')
  if (collection !== 'tasks' || rest.length > 0) return error(404, 'Not found')

  if (req.method === 'POST') {
    // A page on another site can send a form or plain text here without asking the browser first, but not JSON.
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return error(415, 'Send JSON')
  } else if (req.method !== 'GET') return error(405, 'Method not allowed')

  if (idText === undefined) {
    return req.method === 'GET' ? { status: 200, body: { tasks: store.list() } } : addTask(await readBody(req), store, runner)
  }

  const task = /^\d{1,15}$/.test(idText) ? store.get(Number(idText)) : undefined
  if (!task) return error(404, `There is no task ${idText}`)
  if (action === undefined && req.method === 'GET') return { status: 200, body: { task, history: store.history(task.id) } }
  if (action === 'cancel' && req.method === 'POST') {
    if (!runner) return error(409, NOT_SET_UP)
    if (await runner.cancel(task.id)) return { status: 200, body: { task: store.get(task.id) } }
    return error(409, `Task ${task.id} is already ${store.get(task.id)?.state}`)
  }
  return error(404, 'Not found')
}

const NOT_SET_UP = 'No factory is set up. Add its folder to config.json in the Kiln home folder, then restart Kiln'

function addTask(text: string | undefined, store: TaskStore, runner: TaskRunner | undefined): ApiAnswer {
  if (text === undefined) return error(413, 'The task is too long')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return error(400, "The task isn't valid JSON")
  }
  if (!isNewTask(body)) return error(400, 'A task needs "repo", "title" and "text", and nothing else')
  if (!runner) return error(409, NOT_SET_UP)

  let workflow: string
  try {
    workflow = runner.factoryFor(body.repo).name
  } catch (err) {
    return error(422, err instanceof Error ? err.message : String(err))
  }
  const { task } = store.add({ ...body, source: 'manual', dedupeKey: `manual:${randomUUID()}`, workflow })
  runner.wake()
  return { status: 201, body: { task: store.get(task.id) } }
}

/** Undefined when it is too long. */
async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= MAX_BODY_BYTES) chunks.push(chunk)
  }
  return size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks).toString('utf8')
}
