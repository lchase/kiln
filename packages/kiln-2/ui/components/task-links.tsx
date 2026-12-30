import { GitPullRequestIcon, TicketIcon } from 'lucide-react'
import type { CurrentCheck, TaskSummary } from '../../src/task.js'
import { currentCheckLabel, issueLabel, pullRequestLabel, waitLabel } from '@/lib/task-view'

/** The task's item in its source, as a link when it has an address. */
export function IssueLink({ task }: { task: TaskSummary }) {
  const issue = issueLabel(task)
  if (!issue) return null
  const content = (
    <>
      <TicketIcon aria-hidden className="size-3.5" />
      {issue}
    </>
  )
  if (!task.url) return <span className="inline-flex items-center gap-1 wrap-anywhere">{content}</span>
  return (
    <a href={task.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 wrap-anywhere hover:underline">
      {content}
    </a>
  )
}

export function PullRequestLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">
      <GitPullRequestIcon aria-hidden className="size-4 shrink-0" />
      {pullRequestLabel(url)}
    </a>
  )
}

/** Which of the repository's checks Kiln runs now, and for how long. */
export function CurrentCheckLine({ check, now }: { check: CurrentCheck; now: Date }) {
  return (
    <>
      {currentCheckLabel(check)}: <code className="font-mono">{check.command}</code>, {waitLabel(now.getTime() - Date.parse(check.startedAt))}
    </>
  )
}
