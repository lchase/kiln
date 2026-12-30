<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
import { useState, type ReactNode } from 'react'
import { CheckIcon, CircleHelpIcon, TriangleAlertIcon, XIcon, type LucideIcon } from 'lucide-react'
=======
import type { ReactNode } from 'react'
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
import { nameLabel, type HistoryEntry, type TaskChanges, type TaskDetails } from '../../src/task.js'
import { allStages, reviewOf, sourcesFor, type Criterion, type Finding, type Review } from '../../src/review.js'
import { Changes } from '@/components/changes'
import { Fold } from '@/components/fold'
import { ChecksForApproval } from '@/components/checks'
import { Markdown } from '@/components/markdown'
import { OutputValue } from '@/components/output-value'
import { StageOutput } from '@/components/stage-output'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { fileUrl, useChanges, type Loaded } from '@/lib/api'
import { isPicture, outputsOf, visitLabel, type Tone } from '@/lib/task-view'
import { cn } from '@/lib/utils'
import { findingPlace, findingsLabel, glanceOf, verdictOf } from '@/lib/review-view'

/** What the stages left for a review. Empty for a factory that names no place for it. */
export const reviewFor = (details: TaskDetails, approval?: string): Review => reviewOf(details.history, sourcesFor(allStages(details), approval) ?? {})

/** The whole review in a few lines, for beside the answer. */
export function ReviewGlance({ review, history, changes }: { review: Review; history: HistoryEntry[]; changes: Loaded<TaskChanges> }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2 text-sm">
      {glanceOf(review, history, changes.data).map(({ name, text, tone, details }) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="flex min-w-0 flex-col gap-1">
            <Badge variant={tone} className="max-w-full wrap-anywhere whitespace-normal">
              {text}
            </Badge>
            {details?.map((detail) => (
              <span key={detail} className="text-muted-foreground wrap-anywhere">
                {detail}
              </span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  )
}

interface ReviewResultProps {
  details: TaskDetails
  /** The stage visit that asks for the approval, whose own output you approve too. */
  about?: string
  /** The findings to send back. Undefined when there is nothing to answer. */
  picked?: ReadonlySet<string>
  onPick?: (key: string) => void
}

/** What to judge the work by, apart from the diff: what was asked and shown, how the ticket was read, the findings and the checks. */
export function ReviewResult({ details, about, picked, onPick }: ReviewResultProps) {
  const { task, history } = details
  const review = reviewFor(details)
  const outputs = about === undefined ? [] : outputsOf(history, about)
<<<<<<< 3d23801ab107da0d4258d8793767e8e60ef6a13d
  const open = review.findings.filter(({ isOpen }) => isOpen)
  const glance = glanceOf(review, history, changes.data)
  const toneOf = (...names: string[]) => glance.filter(({ name }) => names.includes(name)).map(({ tone }) => tone)

  const parts: Part[] = [
    {
      name: 'result',
      title: 'Result',
      // The numbers are read out in full inside the part.
      count: review.criteria.length > 0 ? `${review.criteria.filter(({ status }) => status === 'proven').length}/${review.criteria.length}` : undefined,
      tones: toneOf('Criteria'),
      content: (
        <>
          <ReviewResult taskId={task.id} review={review} />
          {about !== undefined && outputs.length > 0 && (
            <Section title="What you approve with it" about={`From ${visitLabel(about)}`}>
              {outputs.map((output) => (
                <StageOutput key={output.name} {...output} isAlone />
              ))}
            </Section>
          )}
          {review.reading && (
            <Section title="How the ticket was read" about={`From ${visitLabel(review.reading.visit)}`}>
              <OutputValue value={review.reading.value} />
            </Section>
          )}
        </>
      ),
    },
  ]
  if (review.findings.length > 0 || review.isReviewOld) {
    parts.push({
      name: 'findings',
      title: 'Findings',
      count: String(open.length),
      tones: toneOf('Findings'),
      content: (
=======
  return (
    <>
      {review.criteria.length > 0 && (
        <Section title="Does it do what the ticket asked?" about={criteriaLabel(review)}>
          <ul className="flex flex-col">
            {review.criteria.map((criterion) => (
              <CriterionRow key={criterion.id} taskId={task.id} criterion={criterion} visit={review.proofVisit} />
            ))}
          </ul>
        </Section>
      )}
      {about !== undefined && outputs.length > 0 && (
        <Section title="What you approve with it" about={`From ${visitLabel(about)}`}>
          {outputs.map((output) => (
            <StageOutput key={output.name} {...output} isAlone />
          ))}
        </Section>
      )}
      {review.reading && (
        <Section title="How the ticket was read" about={`From ${visitLabel(review.reading.visit)}`}>
          <OutputValue value={review.reading.value} />
        </Section>
      )}
      {(review.findings.length > 0 || review.isReviewOld) && (
>>>>>>> 6c95a07bc005054ae4917f46ccceb9a6504ea2cf
        <Section title="What the reviews found" about={findingsLabel(review)}>
          {review.isReviewOld && (
            <Alert variant="changes">
              <AlertTitle>Not reviewed since the last change</AlertTitle>
              <AlertDescription>The code changed after the newest review.</AlertDescription>
            </Alert>
          )}
          <ul className="flex flex-col">
            {review.findings.map((finding) => (
              <FindingRow key={finding.key} finding={finding} isPicked={picked?.has(finding.key)} onPick={onPick} />
            ))}
          </ul>
        </Section>
      )}
      <Section title="How it was checked">
        <ChecksForApproval history={history} />
      </Section>
    </>
  )
}

/** Every changed file, with the open findings on its lines. */
export function ReviewChanges({ details }: { details: TaskDetails }) {
  const { task } = details
  const changes = useChanges(task.id, task.position)
  const open = reviewFor(details).findings.filter(({ isOpen }) => isOpen)
  return (
    <Section title="What changed" about="Open a file to see its lines">
      {changes.error && (
        <Alert variant="destructive">
          <AlertTitle>The changes couldn't be loaded</AlertTitle>
          <AlertDescription>{changes.error}</AlertDescription>
        </Alert>
      )}
      {changes.data?.files.length === 0 && <p className="text-sm text-muted-foreground">Nothing is different from where the task started.</p>}
      {changes.data && <Changes taskId={task.id} version={task.position} changes={changes.data} findings={open} />}
    </Section>
  )
}

function Section({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {about && <CardDescription>{about}</CardDescription>}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3 text-sm">{children}</CardContent>
    </Card>
  )
}

const RESULTS: Record<Criterion['status'], { label: string; icon: LucideIcon; color: string }> = {
  proven: { label: 'Proven', icon: CheckIcon, color: 'text-pass' },
  failed: { label: 'Not met', icon: XIcon, color: 'text-destructive' },
  unproven: { label: 'Not proven', icon: CircleHelpIcon, color: 'text-changes' },
}

/** The verdict first, then what needs checking, then a row for each criterion. */
export function ReviewResult({ taskId, review }: { taskId: number; review: Review }) {
  const { sentence, toCheck } = verdictOf(review)
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <p className="max-w-[70ch] text-[15px] leading-6 font-semibold">{sentence}</p>
      {toCheck.length > 0 && (
        <ul aria-label="To check" className="flex max-w-[70ch] list-disc flex-col gap-1 pl-5 text-sm">
          {toCheck.map(({ text, place, criterion }) => (
            <li key={`${place} ${text}`} className="wrap-anywhere">
              {text}{' '}
              {criterion ? (
                <a href={`#criterion-${criterion}`} className="font-mono text-xs text-muted-foreground underline underline-offset-4">
                  {place}
                </a>
              ) : (
                <span className="font-mono text-xs text-muted-foreground">{place}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {review.criteria.length > 0 && (
        <ul aria-label="Criteria" className="flex flex-col divide-y rounded-md bg-muted/50">
          {review.criteria.map((criterion) => (
            <CriterionRow key={criterion.id} taskId={taskId} criterion={criterion} visit={review.proofVisit} />
          ))}
        </ul>
      )}
    </section>
  )
}

function CriterionRow({ taskId, criterion: { id, text, status, how, caveat, shows, files }, visit }: { taskId: number; criterion: Criterion; visit?: string }) {
  const { label, icon: Icon, color } = RESULTS[status]
  return (
    <li id={`criterion-${id}`} className="scroll-mt-4 px-3 py-2">
      <Fold
        startsOpen={status !== 'proven'}
        title={
          <>
            <span className="font-mono text-xs text-muted-foreground">{id}</span>
            <span className="min-w-0 flex-1 basis-60 wrap-anywhere">{text}</span>
            {how && <span className="text-xs text-muted-foreground">{how}</span>}
            <span className={cn('flex items-center gap-1', status !== 'proven' && color)}>
              <Icon aria-hidden className={cn('size-4', color)} />
              {label}
            </span>
          </>
        }
      >
        <div className="flex min-w-0 flex-col gap-2 pt-2 pl-6">
          <div className="max-w-[70ch] text-[15px] leading-6">
            <Markdown text={shows} />
          </div>
          {caveat && <p className="max-w-[70ch] text-[15px] leading-6">Caveat: {caveat}</p>}
          {visit && files.length > 0 && (
            <ul className="flex flex-wrap gap-3">
              {files.map((name) => (
                <li key={name} className="min-w-0">
                  <a href={fileUrl(taskId, visit, name)} target="_blank" rel="noreferrer" className="flex flex-col gap-1 underline underline-offset-4">
                    {isPicture(name) && <img src={fileUrl(taskId, visit, name)} alt="" loading="lazy" className="max-h-56 max-w-full rounded-md border bg-muted object-contain" />}
                    <span className="wrap-anywhere">{name}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Fold>
    </li>
  )
}

function FindingRow({ finding, isPicked = false, onPick }: { finding: Finding; isPicked?: boolean; onPick?: (key: string) => void }) {
  const { key, isOpen, severity, problem, fix, lens, visit } = finding
  return (
    <li className="flex flex-col items-start gap-2 border-t py-3 first:border-t-0 first:pt-0 last:pb-0 md:flex-row md:gap-4">
      <div className="shrink-0 md:w-32">
        <Badge variant={isOpen ? 'changes' : 'outline'}>{isOpen ? `Open${severity ? ` · ${severity}` : ''}` : 'Not found again'}</Badge>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="wrap-anywhere">{problem}</span>
        {fix && isOpen && <span className="text-muted-foreground wrap-anywhere">Suggested: {fix}</span>}
        <span className="text-xs text-muted-foreground wrap-anywhere">
          {lens && `${nameLabel(lens)} · `}
          <span className="font-mono">{findingPlace(finding)}</span> · {visitLabel(visit)}
        </span>
      </div>
      {isOpen && onPick && (
        <Label className="min-h-8 shrink-0 cursor-pointer font-normal">
          <Checkbox checked={isPicked} onCheckedChange={() => onPick(key)} />
          Send back
        </Label>
      )}
    </li>
  )
}
