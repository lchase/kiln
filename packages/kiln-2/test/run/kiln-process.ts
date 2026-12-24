// A Kiln in its own process, for tests that kill it. It adds one task unless there is one, approves whatever it is
// asked, except for the first time when SEND_BACK is set, and ends when the task has ended. KILL_AT, such as `before:3`, kills it around its third save.
import path from 'node:path'
import { createRedactor } from '../../src/redact.js'
import { TaskRunner } from '../../src/run/runner.js'
import { isFinal, TaskStore, type TaskState } from '../../src/store.js'

const [home = '', factoryDir = '', repo = ''] = process.argv.slice(2)
const [when, count] = (process.env.KILL_AT ?? '').split(':')
const REPO = 'your-name/your-repo'

// Nobody is here to help a failed task.
const hasEnded = (state: TaskState) => isFinal(state) || state === 'failed'

class KilledStore extends TaskStore {
  #saves = 0
  override record(...args: Parameters<TaskStore['record']>): ReturnType<TaskStore['record']> {
    this.#saves += 1
    const isHere = this.#saves === Number(count)
    if (isHere && when === 'before') process.kill(process.pid, 'SIGKILL')
    const task = super.record(...args)
    if (isHere && when === 'after') process.kill(process.pid, 'SIGKILL')
    if (hasEnded(task.state)) console.log(`saves:${this.#saves}`)
    if (args[1].events?.some((event) => event.type === 'visit.started' && event.visit.endsWith('#2'))) console.log(`round-two:${this.#saves}`)
    return task
  }
}

const store = new KilledStore(path.join(home, 'kiln.db'), createRedactor({}))
const runner = new TaskRunner({ store, home, factoryDir, repos: { [REPO]: repo }, adapter: 'mock' })
store.add({ source: 'manual', dedupeKey: 'one', repo: REPO, title: 'Fix export', text: 'x', workflow: 'Simple' })

const answer = () => {
  const task = store.list()[0]
  const asked = task?.state === 'waiting' && store.history(task.id).findLast((entry) => entry.type === 'approval.opened')
  if (task && asked && asked.type === 'approval.opened') {
    const isFirst = !store.history(task.id).some((entry) => entry.type === 'approval.answered')
    const answer = process.env.SEND_BACK && isFirst ? 'revise' : 'approve'
    runner.answer(task.id, { approval: asked.visit, answer, by: 'test', note: 'x' })
  }
  if (task && hasEnded(task.state)) process.exit(0)
}
// After the save that announced it, like an answer from the page.
store.onChange(() => setImmediate(answer))
runner.start()
answer()
