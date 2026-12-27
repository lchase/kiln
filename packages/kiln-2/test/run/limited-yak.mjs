// Stands in for yak and an agent on a Claude plan. The file named by the first argument says how full the plan is:
// `{ "used": 0.4, "resetsAt": 1790000000 }`. With `used` at 1, the agent is refused, in the messages that Claude Code gives then.
// Without the file, it is an agent with an API key.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const [planFile, ...args] = process.argv.slice(2)
const option = (name) => args[args.indexOf(name) + 1]
const runId = option('--run-id')
const runDir = path.join(option('--runs-dir'), runId)
const append = (file, entry) => appendFileSync(path.join(runDir, file), `${JSON.stringify(entry)}\n`)
const journal = (event) => append('journal.jsonl', { ...event, runId, at: new Date().toISOString() })
const say = (message) => append('sessions/work.jsonl', message)

mkdirSync(path.join(runDir, 'artifacts'), { recursive: true })
mkdirSync(path.join(runDir, 'sessions'))
journal({ t: 'run.started', workflow: 'limited', inputHash: '', adapter: 'mock', isolation: 'none', pid: process.pid })
say({ type: 'system', subtype: 'init', model: 'claude-sonnet', claude_code_version: '2.1.0' })

const plan = existsSync(planFile) ? JSON.parse(readFileSync(planFile, 'utf8')) : undefined
const isRefused = plan?.used === 1
if (plan) {
  const status = isRefused ? 'rejected' : 'allowed'
  const weekly = { utilization: 0.26, resetsAt: plan.resetsAt + 400_000, status: 'allowed' }
  const windows = { five_hour: { utilization: plan.used, resetsAt: plan.resetsAt, status }, seven_day: weekly }
  say({ type: 'rate_limit_event', rate_limit_info: { status, resetsAt: plan.resetsAt, rateLimitType: 'five_hour', isUsingOverage: false, unifiedWindows: windows } })
}
if (isRefused) {
  // It was halfway.
  appendFileSync('half.txt', 'half\n')
  const text = "You've hit your 5-hour limit · resets 9:31pm (UTC)"
  say({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text }] }, error: 'rate_limit' })
  say({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: text })
  journal({ t: 'step.failed', stepId: 'work', failure: { reason: 'adapter-error', detail: `Claude Code returned an error result: ${text}`, recoverable: true } })
  journal({ t: 'run.finished', status: 'failed' })
} else {
  say({ type: 'assistant', message: { model: 'claude-sonnet', content: [{ type: 'text', text: 'Done.' }] } })
  const isPlan = readFileSync(option('--runs-dir') + `/../visits/${runId}.json`, 'utf8').includes('"name":"plan"')
  writeFileSync(path.join(runDir, 'artifacts', 'output.json'), JSON.stringify(isPlan ? { plan: { steps: ['Do it'] } } : { text: 'built' }))
  journal({ t: 'run.finished', status: 'ok' })
}
