import { useId, useState, type FormEvent } from 'react'
import { PencilIcon } from 'lucide-react'
import type { FactoryVersion } from '../../src/factory-versions.js'
import { resultsOf, type FinishedTask } from '../../src/results.js'
import { Bars } from '@/components/chart'
import { FileChanges } from '@/components/changes'
import { Loading } from '@/components/loading'
import { BackLink, PageHeader } from '@/components/page-header'
import { PickFilter } from '@/components/pick-filter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { diffOfVersions, nameVersion, useFinished, useNow, useVersionChange, useVersions } from '@/lib/api'
import { pickTasks } from '@/lib/results-view'
import { Link, useQuery } from '@/lib/router'
import { kindOf, whenLabel } from '@/lib/task-view'
import { codeOf, newerTools, numbersOf, ranWithLabel, rowsOf, rowWith, tasksLabel, VERSION_MEASURES, type VersionRow } from '@/lib/versions-view'

const VERSIONS = '/results/versions'
const compareLink = (from: string, to: string, apart: boolean) => `${VERSIONS}/compare?${new URLSearchParams({ from, to, ...(apart ? { apart: 'yes' } : {}) })}`

/** Both pages need the versions and the tasks that ran on them. `version` changes with the tasks. */
function useData(version: number) {
  const [renamed, setRenamed] = useState(0)
  const versions = useVersions(version + renamed / 1000)
  const finished = useFinished(version)
  return { versions: versions.data?.versions, tasks: finished.data?.tasks, error: versions.error ?? finished.error, askAgain: () => setRenamed((before) => before + 1) }
}

const Failed = ({ error }: { error: string }) => (
  <Alert variant="destructive">
    <AlertTitle>The versions couldn't be loaded</AlertTitle>
    <AlertDescription>{error}</AlertDescription>
  </Alert>
)

export function VersionsPage({ version }: { version: number }) {
  const { versions, tasks, error, askAgain } = useData(version)
  return (
    <>
      <PageHeader title="Factory versions" above={<BackLink href="/results" label="Results" />}>
        Each change to your factory's files makes a new version. See whether it did any good.
      </PageHeader>
      {error && <Failed error={error} />}
      {!error && (!versions || !tasks) && <Loading />}
      {versions && tasks && <VersionList versions={versions} all={tasks} onRenamed={askAgain} />}
    </>
  )
}

/** How many of the newest versions have a bar in each chart. */
const BARS = 8

export function VersionList({ versions, all, onRenamed }: { versions: FactoryVersion[]; all: FinishedTask[]; onRenamed: () => void }) {
  const now = useNow(60_000)
  const id = useId()
  const [apart, setApart] = useQuery('apart')
  const [repo, setRepo] = useQuery('repo')
  const [kind, setKind] = useQuery('kind')
  if (versions.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No version yet</EmptyTitle>
          <EmptyDescription>Once the first task starts, you see here which version of your factory it ran on.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  const isApart = apart !== undefined
  const { tasks } = pickTasks(all, { repo, kind }, now)
  const rows = rowsOf(versions, tasks, isApart)
  const sorted = (options: [string, string][]) => [...new Map(options)].sort(([, a], [, b]) => a.localeCompare(b))
  const repos = sorted(all.map((task) => [task.repo, task.repo]))
  const kinds = sorted(all.map((task) => [kindOf(task).key, kindOf(task).label]))
  // The box stays when it is what makes them the same.
  const canJoin = new Set(versions.map(({ workings }) => workings)).size < versions.length
  const drawn = rows.map((row) => ({ row, numbers: numbersOf(row.tasks), results: resultsOf(row.tasks) })).filter(({ results }) => results.changes.length > 0)
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {(repos.length > 1 || repo !== undefined) && <PickFilter label="Repository" options={repos} wanted={repo} onChange={setRepo} unknown="Another one" />}
        {(kinds.length > 1 || kind !== undefined) && <PickFilter label="Kind of work" options={kinds} wanted={kind} onChange={setKind} />}
        {canJoin && (
          <Field orientation="horizontal" className="w-auto">
            <Checkbox id={id} checked={!isApart} onCheckedChange={(checked) => setApart(checked === true ? undefined : 'yes')} />
            <FieldLabel htmlFor={id} className="font-normal">
              Show versions that differ only in scorers or in the setup of repositories as one
            </FieldLabel>
          </Field>
        )}
      </div>
      {drawn.length > 0 ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-semibold">Changes on each version</h2>
            <p className="max-w-[80ch] text-xs text-muted-foreground">
              The newest first{drawn.length > BARS ? `, and only the last ${BARS}` : ''}. With only a few changes, a difference can be chance or a harder ticket.
            </p>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
            {VERSION_MEASURES.map(({ id: measure, name, about, names }) => {
              const bars = drawn.slice(0, BARS).flatMap(({ row, numbers }) => {
                const number = numbers.get(measure)
                return [{ key: row.key, name: row.title, value: number ? `${number.value} (${number.count})` : 'None merged yet', usual: number?.usual ?? 0, notable: number?.notable ?? 0, about: number?.about }]
              })
              return (
                <section key={measure} aria-label={name} className="flex min-w-0 flex-col gap-4 rounded-md bg-muted/50 p-4 lg:odd:last:col-span-2">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-sm font-semibold">{name}</h3>
                    <p className="text-xs text-muted-foreground">{about}</p>
                  </div>
                  <Bars names={names} bars={bars} />
                </section>
              )
            })}
          </div>
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">No change has ended on any of them yet, so there is nothing to compare.</p>
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">What is different</h2>
        <ul className="flex flex-col divide-y rounded-md bg-muted/50">
          {rows.map((row) => (
            <li key={row.key} className="p-4">
              <Version row={row} beforeTitle={rowWith(rows, row.before)?.title} isApart={isApart} now={now} onRenamed={onRenamed} />
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

/** How many differences show before you open the comparison. */
const CHANGES_AT_FIRST = 5

function Version({ row, beforeTitle, isApart, now, onRenamed }: { row: VersionRow; beforeTitle?: string; isApart: boolean; now: Date; onRenamed: () => void }) {
  const [isNaming, setIsNaming] = useState(false)
  const { key, title, versions, since, isCurrent, unfinished, before, changes, tasks } = row
  const newer = newerTools(tasks)
  const facts = [
    since === undefined ? 'No task yet' : `First task ${whenLabel(since, now)}`,
    ...(tasks.length > 0 ? [`${tasksLabel(tasks.length)} ended`] : []),
    ...(unfinished > 0 ? [`${unfinished} not ended`] : []),
    ...(versions.length > 1 ? [`${versions.length} versions that differ only in scorers or in the setup of repositories`] : []),
  ]
  return (
    <article aria-label={title} className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold wrap-anywhere">
            {title}
            {title !== codeOf(key) && <span className="font-mono text-xs font-normal text-muted-foreground">{codeOf(key)}</span>}
            {isCurrent && <Badge>New tasks use it</Badge>}
          </h3>
          <p className="text-xs text-muted-foreground">{facts.join(' · ')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!isNaming && (
            <Button variant="ghost" size="sm" onClick={() => setIsNaming(true)}>
              <PencilIcon aria-hidden data-icon="inline-start" />
              {versions.some(({ name }) => name) ? 'Rename' : 'Give it a name'}
            </Button>
          )}
          {before && changes && (
            <Button asChild variant="outline" size="sm">
              <Link href={compareLink(before, versions[0]!.version, isApart)}>Compare with {beforeTitle}</Link>
            </Button>
          )}
        </div>
      </div>
      {isNaming && <NameForm versions={versions} onEnd={() => setIsNaming(false)} onRenamed={onRenamed} />}
      {before === undefined && <p className="text-muted-foreground">The first version that a task ran on.</p>}
      {before !== undefined && !changes && <p className="text-muted-foreground">Kiln has no copy of this version or the one before any more, so it can't tell what changed.</p>}
      {changes && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {changes.slice(0, CHANGES_AT_FIRST).map(({ text }) => (
            <li key={text} className="wrap-anywhere">
              {text}
            </li>
          ))}
          {changes.length > CHANGES_AT_FIRST && <li className="text-muted-foreground">And {changes.length - CHANGES_AT_FIRST} more</li>}
        </ul>
      )}
      {newer.length > 0 && (
        <div className="flex flex-col gap-1 text-xs text-changes">
          <p>Not only the factory changed, and this can change the results too:</p>
          {newer.map((line) => (
            <p key={line} className="wrap-anywhere">
              {line}
            </p>
          ))}
        </div>
      )}
    </article>
  )
}

const MAX_NAME = 80

function NameForm({ versions, onEnd, onRenamed }: { versions: FactoryVersion[]; onEnd: () => void; onRenamed: () => void }) {
  const id = useId()
  // The one that has the name now, or else the newest.
  const { version, name = '' } = versions.findLast((other) => other.name !== undefined) ?? versions.at(-1)!
  const [text, setText] = useState(name)
  const [error, setError] = useState<string>()
  const [isSaving, setIsSaving] = useState(false)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    setIsSaving(true)
    try {
      await nameVersion(version, text.trim())
      onRenamed()
      onEnd()
    } catch (err) {
      setError((err as Error).message)
      setIsSaving(false)
    }
  }
  return (
    <form onSubmit={save} className="flex max-w-xl flex-col gap-2">
      <Field data-invalid={error !== undefined || undefined}>
        <FieldLabel htmlFor={id}>Name</FieldLabel>
        <div className="flex flex-wrap gap-2">
          <Input id={id} autoFocus value={text} maxLength={MAX_NAME} placeholder="Such as: stricter review" aria-invalid={error !== undefined || undefined} onChange={(event) => setText(event.target.value)} className="min-w-0 flex-1 basis-48" />
          <Button type="submit" disabled={isSaving || text.trim() === name}>
            Save
          </Button>
          <Button type="button" variant="ghost" onClick={onEnd}>
            Cancel
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </Field>
    </form>
  )
}

export function CompareVersionsPage({ version }: { version: number }) {
  const { versions, tasks, error } = useData(version)
  return (
    <>
      <PageHeader title="Compare two versions" above={<BackLink href={VERSIONS} label="Factory versions" />} />
      {error && <Failed error={error} />}
      {!error && (!versions || !tasks) && <Loading />}
      {versions && tasks && <Comparison versions={versions} tasks={tasks} />}
    </>
  )
}

export function Comparison({ versions, tasks }: { versions: FactoryVersion[]; tasks: FinishedTask[] }) {
  const now = useNow(60_000)
  const [wantedFrom, setFrom] = useQuery('from')
  const [wantedTo, setTo] = useQuery('to')
  const [apart] = useQuery('apart')
  const to = wantedTo ?? versions.at(-1)?.version
  const from = wantedFrom ?? versions.find(({ version }) => version === to)?.before
  const own = rowsOf(versions, tasks, true)
  const joined = rowsOf(versions, tasks, apart !== undefined)
  // Two versions that count as one can still be compared with each other.
  const rows = rowWith(joined, from) === rowWith(joined, to) ? own : joined
  const [before, after] = [rowWith(rows, from), rowWith(rows, to)]
  // The newest first, as on the page before.
  const options = own.map(({ key, title, since }): [string, string] => {
    const name = title === codeOf(key) ? rowWith(joined, key)!.title : title
    return [key, `${codeOf(key)}${name === codeOf(key) ? '' : ` ${name}`}${since ? `, ${whenLabel(since, now)}` : ''}`]
  })
  if (!from || !to || !before || !after) return <p className="text-sm text-muted-foreground">There are no two versions to compare yet.</p>
  const isJoined = [before, after].some((row) => row.versions.length > 1)
  const [numbersBefore, numbersAfter] = [numbersOf(before.tasks), numbersOf(after.tasks)]
  const titles = [before.title, after.title]
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <PickFilter label="From" options={options} wanted={from} onChange={setFrom} hasAll={false} isWide />
        <PickFilter label="To" options={options} wanted={to} onChange={setTo} hasAll={false} isWide />
      </div>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Results</h2>
        <div className="rounded-md bg-muted/50">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <span className="sr-only">Number</span>
                </TableHead>
                {titles.map((title, index) => (
                  <TableHead key={index} className="min-w-32 whitespace-normal wrap-anywhere">
                    {title}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {VERSION_MEASURES.map(({ id, name }) => (
                <TableRow key={id}>
                  <TableHead scope="row" className="whitespace-normal">
                    {name}
                  </TableHead>
                  {[numbersBefore, numbersAfter].map((numbers, index) => {
                    const number = numbers.get(id)
                    return (
                      <TableCell key={index} className="tabular-nums">
                        {number ? (
                          <>
                            {number.value} <span className="text-xs text-muted-foreground">({number.count})</span>
                          </>
                        ) : (
                          '–'
                        )}
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
              {(['models', 'claudeCode'] as const).map((what) => (
                <TableRow key={what}>
                  <TableHead scope="row" className="whitespace-normal">
                    {what === 'models' ? 'Models' : 'Claude Code'}
                  </TableHead>
                  {[before, after].map((row, index) => (
                    <TableCell key={index} className="whitespace-normal wrap-anywhere">
                      {ranWithLabel(row.tasks, what)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {isJoined && <p className="text-xs text-muted-foreground">With the tasks of versions that differ only in scorers or in the setup of repositories.</p>}
      </section>
      <Difference key={`${from} ${to}`} from={from} to={to} />
    </>
  )
}

function Difference({ from, to }: { from: string; to: string }) {
  const { data, error } = useVersionChange(from, to)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">What changed</h2>
      {error && <Failed error={error} />}
      {!data && !error && <Loading />}
      {data && data.files.length === 0 && <p className="text-sm text-muted-foreground">Nothing. These are the same version.</p>}
      {data && data.files.length > 0 && (
        <>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {data.changes.map(({ text }) => (
              <li key={text} className="wrap-anywhere">
                {text}
              </li>
            ))}
          </ul>
          <FileChanges files={data.files} diffOf={(file) => diffOfVersions(from, to, file)} version={0} rest={`Kiln's copy of the version is in factories/${to} in its home folder.`} />
        </>
      )}
    </section>
  )
}
