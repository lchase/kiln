import type { ReactNode } from 'react'
import { CHANGED, isClear, LIMIT_REACHED, lostLabel, releaseLabel, START_QUESTION, type TicketPlanDetails, type TicketPlanSummary } from '../../src/plan.js'
import { Loading } from '@/components/loading'
import { PlanApprovalForm } from '@/components/plan-approval'
import { LostForm, PlanChangesForm } from '@/components/plan-changes'
import { PlanOrderForm, REFUSED_TITLE, UNCLEAR_TITLE } from '@/components/plan-order'
import { PlanLimitForm } from '@/components/plan-run'
import { StartsAlone } from '@/components/started-alone'
import { PlanReleasesForm } from '@/components/plan-releases'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { usePlan } from '@/lib/api'
import { Link } from '@/lib/router'

/** What a plan asks you now, one thing at a time, in the order of `asksOf`. */
function questionOf(details: TicketPlanDetails, isInInbox: boolean): { title: string; form: ReactNode } | undefined {
  const { plan, order, lost, changes, releases } = details
  if (plan.ended) return undefined
  if (!plan.approved) {
    if (!isClear(order)) return { title: plan.tickets.some(({ refused }) => refused) ? REFUSED_TITLE : UNCLEAR_TITLE, form: <PlanOrderForm details={details} /> }
    if (plan.start === 'alone') return isInInbox ? undefined : { title: 'This plan starts by itself soon', form: <StartsAlone plan={plan} /> }
    return isInInbox && plan.later ? undefined : { title: START_QUESTION, form: <PlanApprovalForm details={details} isInInbox={isInInbox} /> }
  }
  if (plan.paused?.why === 'limit') return { title: LIMIT_REACHED, form: <PlanLimitForm details={details} /> }
  if (lost[0]) return { title: lostLabel(lost[0]), form: <LostForm key={lost[0].key} details={details} lost={lost[0]} /> }
  if (changes) return { title: CHANGED, form: <PlanChangesForm key={plan.next?.at} details={details} /> }
  return releases.length > 0 ? { title: releaseLabel(releases), form: <PlanReleasesForm details={details} /> } : undefined
}

/** On the plan's own page. Nothing when it asks nothing. */
export function PlanQuestion({ details }: { details: TicketPlanDetails }) {
  const question = questionOf(details, false)
  return (
    question && (
      <Card>
        <CardHeader>
          <CardTitle className="text-base wrap-anywhere">{question.title}</CardTitle>
        </CardHeader>
        <CardContent>{question.form}</CardContent>
      </Card>
    )
  )
}

/** A plan that needs you, as the Inbox shows it. */
export function PlanToAnswer({ summary: { id, title } }: { summary: TicketPlanSummary }) {
  const { data, error } = usePlan(id)
  if (!data) {
    return error ? (
      <Alert variant="destructive">
        <AlertTitle>The plan couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Loading />
    )
  }
  const question = questionOf(data, true)
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="text-base leading-snug wrap-anywhere">{question?.title ?? 'This no longer needs you'}</CardTitle>
        <CardDescription>
          <Link href={`/plans/${id}`} className="underline underline-offset-4">
            {title}
          </Link>
        </CardDescription>
      </CardHeader>
      <CardContent>{question?.form ?? <p className="text-sm">{data.plan.approved ? 'This plan goes on. Its page shows how far it is.' : data.plan.start === 'alone' ? 'It starts by itself soon.' : 'You left this plan for later. You can still approve it on its page.'}</p>}</CardContent>
    </Card>
  )
}
