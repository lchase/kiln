import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRedactor } from '../src/redact.js'
import { startServer, type RunningServer } from '../src/server.js'
import { TaskStore } from '../src/store.js'

/** `fetch` normalizes paths and forbids setting Host, so send it raw. */
function get(url: string, target: string, host?: string): Promise<{ status?: number; body: string }> {
  const { port } = new URL(url)
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: target, headers: { host: host ?? `127.0.0.1:${port}` } }, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
      .on('error', reject)
      .end()
  })
}

describe('server', () => {
  const store = new TaskStore(':memory:', createRedactor({}))
  let dir: string
  let server: RunningServer

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kiln2-server-'))
    await mkdir(path.join(dir, 'ui', 'assets'), { recursive: true })
    await writeFile(path.join(dir, 'ui', 'index.html'), '<title>Kiln 2.0</title>')
    await writeFile(path.join(dir, 'ui', 'assets', 'app.js'), 'app()')
    await writeFile(path.join(dir, 'secret.txt'), 'secret')
    server = await startServer({ port: 0, uiDir: path.join(dir, 'ui'), api: { store, user: 'lawrence' } })
  })
  afterEach(() => server.close())

  it('serves the page at / and at any page path', async () => {
    for (const target of ['/', '/tasks/12']) {
      expect(await get(server.url, target)).toEqual({ status: 200, body: '<title>Kiln 2.0</title>' })
    }
  })

  it('serves built files, and 404s for ones that do not exist', async () => {
    const res = await fetch(`${server.url}/assets/app.js`)
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await res.text()).toBe('app()')
    expect((await get(server.url, '/assets/gone.js')).status).toBe(404)
  })

  it('does not serve files outside the UI folder', async () => {
    for (const target of ['/../secret.txt', '/assets/../../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt']) {
      expect((await get(server.url, target)).status).toBe(404)
    }
  })

  it('refuses other host names and other methods', async () => {
    expect((await get(server.url, '/', 'evil.example')).status).toBe(403)
    expect((await fetch(server.url, { method: 'POST' })).status).toBe(405)
  })

  it('says how to fix a page that is not built', async () => {
    const unbuilt = await startServer({ port: 0, uiDir: path.join(dir, 'none'), api: { store, user: 'lawrence' } })
    expect(await get(unbuilt.url, '/')).toMatchObject({ status: 500, body: expect.stringContaining('npm run build') })
    await unbuilt.close()
  })

  it('names the port when it is taken', async () => {
    const port = Number(new URL(server.url).port)
    await expect(startServer({ port, uiDir: dir, api: { store, user: 'lawrence' } })).rejects.toThrow(`port ${port} is already in use`)
  })
})
