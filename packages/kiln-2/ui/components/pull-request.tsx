import type { ReactNode } from 'react'
import { GitPullRequestIcon } from 'lucide-react'
import { isFinal, isTakenOver, lastCommit, type HistoryEntry, type Task, type TaskDetails, type TaskSummary } from '../../src/task.js'
import { checkedNow, stepsToMerge, threadsOf, turnOf, type Thread } from '../../src/open-pull-request.js'
import { FailedChecks } from '@/components/checks'
import { Fold } from '@/components/fold'
import { RoundList } from '@/components/rounds'
import { Said } from '@/components/said'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useFollowInfo } from '@/lib/api'
import { ACTORS, costLabel, listLabel, shorten, THREAD_STATES, threadsLabel, waitLabel, whenLabel } from '@/lib/task-view'

/** Who acts next, once the pull request is open. */
export function InReview({ task, history, now }: { task: Task; history: HistoryEntry[]; now: Date }) {
  const { data } = useFollowInfo(task.id)
  const turn = turnOf(task, history)
  return (
    <Alert variant={data?.problem ? 'destructive' : turn?.who === 'you' ? 'human' : 'default'}>
      <AlertTitle>{data?.problem ? 'Kiln has a problem with the pull request' : turn && ACTORS[turn.who].next}</AlertTitle>
      <AlertDescription>
        {data?.problem && <p>{data.problem} It tries again by itself.</p>}
        <p className="wrap-anywhere">{task.reason ?? (turn && `${turn.why}.`)}</p>
        <p>
          Merge it on GitHub to finish this task, or close it to end the task. Kiln looks about once a minute
          {data?.lookedAt && `, last at ${whenLabel(data.lookedAt, now)}`}.
        </p>
      </AlertDescription>
    </Alert>
  )
}

/** Everything about the pull request: what it still needs, the rounds, the comments and the checks. */
export function OnGitHub({ details, summary, now }: { details: TaskDetails; summary: TaskSummary; now: Date }) {
  const { task, history } = details
  const rounds = history.filter(({ type }) => type === 'round.started').length
  const isOver = isFinal(task.state)
  return (
    <section aria-labelledby="on-github" className="flex min-w-0 flex-col gap-4">
      <h2 id="on-github" className="flex items-center gap-2 text-base font-semibold">
        <GitPullRequestIcon aria-hidden className="size-4 shrink-0" />
        On GitHub
      </h2>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {/* On a phone it comes first. */}
        <div className="flex min-w-0 flex-col gap-4 lg:order-last">
          {!isOver && <Steps task={task} history={history} />}
          <Facts history={history} rounds={rounds} until={isOver ? new Date(summary.updatedAt) : now} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {rounds > 0 && (
            <Section title="Rounds" about="Each fix passes the checks and a review in Kiln before it is pushed. One that answers people also waits for you.">
              <RoundList details={details} />
            </Section>
          )}
          <Threads task={task} threads={threadsOf(history)} />
          <Checks task={task} history={history} />
        </div>
      </div>
    </section>
  )
}

function Section({ title, about, children }: { title: string; about?: string; children?: ReactNode }) {
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {about && <CardDescription>{about}</CardDescription>}
      </CardHeader>
      {children && <CardContent>{children}</CardContent>}
    </Card>
  )
}

function Steps({ task, history }: { task: Task; history: HistoryEntry[] }) {
  return (
    <Section title="What is left before you can merge">
      <ul className="flex flex-col gap-3 text-sm">
        {stepsToMerge(task, history).map(({ who, text }) => (
          <li key={text} className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2">
            <Badge variant={who ? ACTORS[who].tone : 'pass'}>{who ? ACTORS[who].label : 'Done'}</Badge>
            <span className="wrap-anywhere">{text}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Facts({ history, rounds, until }: { history: HistoryEntry[]; rounds: number; until: Date }) {
  const opened = history.find(({ type }) => type === 'pull_request.opened')
  const ended = history.findLast((entry) => entry.type === 'pull_request.merged' || entry.type === 'pull_request.closed')
  const outcome = ended && 'outcome' in ended ? ended.outcome : undefined
  const facts = [
    ['Open for', opened ? waitLabel(until.getTime() - Date.parse(opened.at)) : '–'],
    ['Rounds', String(rounds)],
    ...(outcome ? [['Since it was added', waitLabel(outcome.totalMs)], ['Agents worked', waitLabel(outcome.workMs)], ['Cost', costLabel(outcome.usage)]] : []),
    ...(isTakenOver(history) ? [['In your hands', 'Yes']] : []),
  ]
  return (
    <Card>
      <CardContent>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="text-right">{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

function Threads({ task, threads }: { task: Task; threads: Thread[] }) {
  return (
    <Section title="Comments" about={threadsLabel(threads)}>
      {threads.length > 0 && (
        <ul className="flex flex-col gap-3">
          {threads.map((thread) => (
            <ThreadItem key={`${thread.file} ${thread.comments[0]?.id}`} thread={thread} task={task} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function ThreadItem({ thread: { file, line, url, comments, state, commit, hasReturned }, task }: { thread: Thread; task: Task }) {
  const { label, tone } = THREAD_STATES[state]
  const all = <Said comments={comments} />
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant={tone}>{hasReturned ? 'Wrote again' : label}</Badge>
        {file ? (
          <code className="font-mono text-xs wrap-anywhere">
            {file}
            {line !== undefined && `:${line}`}
          </code>
        ) : (
          <span>On the pull request as a whole</span>
        )}
        <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          Open on GitHub
        </a>
        {commit && (
          <a href={`${task.pullRequest?.replace(/\/pull\/\d+$/, '')}/commit/${commit}`} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            Commit {commit.slice(0, 7)}
          </a>
        )}
      </div>
      {state === 'open' ? all : <Fold title={`${comments[0]?.by}: ${shorten(comments[0]?.text ?? '')}`}><div className="mt-2">{all}</div></Fold>}
    </li>
  )
}

/** GitHub's checks on what the pull request has now. While some run, how far they are. */
function Checks({ task, history }: { task: Task; history: HistoryEntry[] }) {
  const { data } = useFollowInfo(task.id)
  const ended = checkedNow(task, history)?.checks
  const live = data?.checks?.commit === lastCommit(history, task) ? data?.checks?.all : undefined
  // One that was started again on GitHub only shows in what Kiln saw last.
  const isRunning = live?.some(({ result }) => result === undefined)
  const checks = (isRunning ? live : (ended ?? live)) ?? []
  const named = (result: string | undefined) => checks.filter((check) => check.result === result).map(({ name }) => name)
  const groups = [
    { label: 'Running', tone: 'live', names: named(undefined) },
    { label: 'Passed', tone: 'pass', names: named('passed') },
    { label: 'Skipped', tone: 'outline', names: named('skipped') },
  ] as const
  return (
    <Section title="GitHub's checks">
      <div className="flex flex-col gap-4 text-sm">
        {checks.length === 0 && <p className="text-muted-foreground">{ended ? 'GitHub runs none on this pull request.' : "Kiln hasn't seen any on the newest commit yet."}</p>}
        {named('failed').length > 0 && (
          <div className="flex min-w-0 flex-col items-start gap-2">
            <Badge variant="destructive">Failed</Badge>
            <FailedChecks checks={checks.flatMap((check) => (check.result === 'failed' ? [{ ...check, result: check.result }] : []))} />
          </div>
        )}
        {groups.map(
          ({ label, tone, names }) =>
            names.length > 0 && (
              <div key={label} className="flex min-w-0 flex-col items-start gap-2">
                <Badge variant={tone}>{label}</Badge>
                <span className="wrap-anywhere">{listLabel(names)}</span>
              </div>
            ),
        )}
      </div>
    </Section>
  )
}
