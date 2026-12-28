import { useState } from 'react'
import type { AwaitedRelease, TicketPlanDetails } from '../../src/plan.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { answerRelease } from '@/lib/api'
import { Link } from '@/lib/router'
import { keyNames } from '@/lib/task-view'

/** What is merged and has to be released before other tickets can start. */
export function PlanReleasesForm({ details }: { details: TicketPlanDetails }) {
  return (
    <div className="flex flex-col gap-5 text-sm">
      <p className="max-w-[70ch] text-[15px] leading-6">
        Kiln can't see releases. Say so once the package is published or the service is deployed. What waits for it then starts, and everything else in the plan goes on meanwhile.
      </p>
      <ul className="flex flex-col divide-y">
        {details.releases.map((release) => (
          <li key={release.key} className="py-4 first:pt-0 last:pb-0">
            <ReleaseForm details={details} release={release} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function ReleaseForm({ details: { plan, tasks }, release: { key, title, behind } }: { details: TicketPlanDetails; release: AwaitedRelease }) {
  const [version, setVersion] = useState('')
  const [problem, setProblem] = useState<string>()
  const [sending, setSending] = useState(false)
  const task = tasks[key]
  const id = `release-${plan.id}-${key}`

  const send = async () => {
    setSending(true)
    setProblem(undefined)
    try {
      await answerRelease(plan.id, key, version.trim() || undefined)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <div className="flex flex-col gap-1 wrap-anywhere">
        {task ? (
          <Link href={`/tasks/${task.id}`} className="font-semibold hover:underline">
            {title}
          </Link>
        ) : (
          <span className="font-semibold">{title}</span>
        )}
        <span>It is merged. Waiting for its release: {keyNames(behind, plan.tickets, tasks)}</span>
      </div>
      {problem && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field className="max-w-sm">
          <FieldLabel htmlFor={id}>Version for the agents (optional)</FieldLabel>
          <Input id={id} placeholder="1.4.0" maxLength={200} value={version} onChange={(event) => setVersion(event.target.value)} />
        </Field>
        <Button type="submit" disabled={sending} aria-label={`The release of ${title} is out`}>
          It is out
        </Button>
      </div>
    </form>
  )
}
