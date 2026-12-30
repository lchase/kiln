import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { handleApi, streamTasks, type TaskApi } from './api.js'

const HOST = '127.0.0.1'

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

export interface ServerOptions {
  port: number
  /** The built UI: `index.html` and `assets/`. */
  uiDir: string
  api: TaskApi
}

export interface RunningServer {
  url: string
  close: () => Promise<void>
}

/** A page on another site can point its own host name at 127.0.0.1 and
 * then read responses. Checking the Host header stops that. */
function isLocalHost(req: IncomingMessage): boolean {
  const port = req.socket.localPort
  return req.headers.host === `127.0.0.1:${port}` || req.headers.host === `localhost:${port}`
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'content-type': type, 'x-content-type-options': 'nosniff' }).end(body)
}

const sendText = (res: ServerResponse, status: number, text: string) =>
  send(res, status, 'text/plain; charset=utf-8', text)

/** An agent made this file, so it must never act as a page of Kiln's own, which could approve things. */
function sendFile(res: ServerResponse, query: URLSearchParams, api: TaskApi): void {
  const { store, runner } = query.has('rerun') ? (api.reruns ?? api) : api
  const [id, visit, name] = ['task', 'visit', 'name'].map((key) => query.get(key) ?? '') as [string, string, string]
  const task = /^\d{1,15}$/.test(id) ? store.get(Number(id)) : undefined
  const file = task && runner?.readFile(task, visit, name)
  if (!file) return sendText(res, 404, 'There is no such file')
  res.setHeader('content-security-policy', "default-src 'none'; sandbox")
  if (file.type === 'application/octet-stream') res.setHeader('content-disposition', 'attachment')
  send(res, 200, file.type, file.content)
}

async function handle(req: IncomingMessage, res: ServerResponse, uiDir: string, api: TaskApi): Promise<void> {
  if (!isLocalHost(req)) return sendText(res, 403, 'Forbidden')

  // URL resolves `..` segments, and an encoded slash stays encoded, so the
  // path cannot leave uiDir.
  const { pathname, searchParams } = new URL(req.url ?? '/', `http://${HOST}`)
  if (pathname === '/api/events' && req.method === 'GET') return streamTasks(res, api.store)
  if (pathname === '/api/files' && req.method === 'GET') return sendFile(res, searchParams, api)
  if (pathname.startsWith('/api/')) {
    const { status, body } = await handleApi(req, pathname, api, searchParams)
    return send(res, status, 'application/json; charset=utf-8', JSON.stringify(body))
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed')

  // Paths without a file extension are pages, which the UI routes itself.
  const file = path.extname(pathname) ? pathname : '/index.html'
  const body = await readFile(path.join(uiDir, file)).catch(() => undefined)

  if (body) return send(res, 200, CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream', body)
  if (file === '/index.html') return sendText(res, 500, 'The web page is not built. Run: npm run build -w @lchase/kiln-2')
  return sendText(res, 404, 'Not found')
}

async function listen(server: Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      reject(err.code === 'EADDRINUSE' ? new Error(`port ${port} is already in use. Pass --port to use another.`) : err)
    })
    server.listen(port, HOST, resolve)
  })
  return (server.address() as AddressInfo).port
}

export async function startServer({ port, uiDir, api }: ServerOptions): Promise<RunningServer> {
  const server = createServer((req, res) => {
    handle(req, res, uiDir, api).catch((err: unknown) => {
      console.error(err)
      if (!res.headersSent) sendText(res, 500, 'Internal error')
      else res.destroy()
    })
  })
  const boundPort = await listen(server, port)

  return {
    url: `http://${HOST}:${boundPort}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}
