// Stands in for yak where a test must decide when a run ends. It starts a child that ignores a polite stop and has its
// own process group unless told otherwise, then waits for a file named `release` in the worktree.
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const option = (name) => args[args.indexOf(name) + 1]
const runId = option('--run-id')
const runDir = path.join(option('--runs-dir'), runId)
const journal = (event) =>
  appendFileSync(path.join(runDir, 'journal.jsonl'), `${JSON.stringify({ ...event, runId, at: new Date().toISOString() })}\n`)

mkdirSync(path.join(runDir, 'artifacts'), { recursive: true })
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {
  detached: !args.includes('--same-group'),
  stdio: 'ignore',
})
// The names of what an agent could see.
writeFileSync('env.json', JSON.stringify(Object.keys(process.env)))
journal({ t: 'run.started', workflow: 'fake', inputHash: '', adapter: 'mock', isolation: 'none', pid: process.pid })
// Comes last and in one piece, because tests go on as soon as it is there.
writeFileSync('child.pid.new', String(child.pid))
renameSync('child.pid.new', 'child.pid')

setInterval(() => {
  if (!existsSync('release')) return
  process.kill(child.pid, 'SIGKILL')
  writeFileSync(path.join(runDir, 'artifacts', 'output.json'), '{"text":"built"}')
  journal({ t: 'run.finished', status: 'ok' })
  process.exit(0)
}, 20)
