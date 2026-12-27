// Serves dist/ui with a mock API, opens the Tasks page in system chromium, screenshots and measures it.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire('/tmp/pw/')('playwright-core')
const root = path.resolve('dist/ui'), out = path.resolve('.kiln-files')
const mk = (id, state, more = {}) => ({ id, state, title: `Task ${state} with a fairly long title to wrap on a phone`, source: 'github', dedupeKey: `github:me/app#${id}`, repo: 'me/app', workflow: 'default', blockedBy: [], createdAt: new Date(Date.now() - 3 * 3600e3).toISOString(), updatedAt: new Date(Date.now() - 2 * 3600e3).toISOString(), position: id, usage: { tokens: 10, usd: 1.2 }, url: `https://github.com/me/app/issues/${id}`, ...more })
const scenarios = {
  finished: [mk(1, 'done', { pullRequest: 'https://github.com/me/app/pull/3' }), mk(2, 'done')],
  mixed: [mk(1, 'waiting', { reason: 'Approve the plan?' }), mk(2, 'failed', { reason: 'Build broke' }), mk(3, 'running', { visit: 'v1' }), mk(4, 'queued'), mk(5, 'done', { pullRequest: 'https://github.com/me/app/pull/9' }), mk(6, 'rejected')],
}
let current = 'finished'
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' }
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify(scenarios[current])}\n\n`)
    return
  }
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  if (url.pathname === '/api/factory') return json({ name: 'f', repositories: [], stages: [{ name: 'build', worker: 'coder', approvals: [] }], problems: [] })
  if (url.pathname === '/api/sources') return json({ sources: [] })
  if (url.pathname === '/api/setup') return json({ problems: [] })
  if (url.pathname.startsWith('/api/')) return json({})
  let f = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname)
  if (!f.startsWith(root) || !fs.existsSync(f)) f = path.join(root, 'index.html')
  res.writeHead(200, { 'content-type': mime[path.extname(f)] ?? 'application/octet-stream' }); res.end(fs.readFileSync(f))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] })
const results = {}
for (const name of Object.keys(scenarios)) for (const width of [390, 1440]) {
  current = name
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  await page.goto(base); await page.waitForSelector('h1')
  await page.waitForTimeout(800)
  const m = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
    h2: [...document.querySelectorAll('h2')].map((h) => h.textContent.trim()),
    cards: document.querySelectorAll('[data-slot="card"]').length,
    doneBadges: [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.textContent.trim() === 'Done').length,
    sections: [...document.querySelectorAll('section')].map((s) => ({ h: s.querySelector('h2')?.textContent.trim(), titles: [...s.querySelectorAll('*')].filter((e) => e.children.length === 0 && /^Task /.test(e.textContent)).map((e) => e.textContent.split(' with')[0]) })),
    counts: document.querySelector('h1')?.parentElement?.textContent,
  }))
  results[`${name}-${width}`] = m
  await page.screenshot({ path: `${out}/${name}-${width}.png`, fullPage: true })
  await page.close()
}
fs.writeFileSync(`${out}/measurements.json`, JSON.stringify(results, null, 1))
console.log(JSON.stringify(results, null, 1))
await browser.close(); server.close()
