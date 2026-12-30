import { useMemo, useState } from 'react'
import type { ChangedFile, TaskChanges } from '../../src/task.js'
import type { Finding } from '../../src/review.js'
import { Fold } from '@/components/fold'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useDiff, useShown } from '@/lib/api'
import { linesOf, type DiffLine } from '@/lib/diff-view'
import { cn } from '@/lib/utils'

/** Every changed file of a task, to open one at a time. */
export function Changes({ taskId, version, changes, findings, round }: { taskId: number; version: number; changes: TaskChanges; findings: Finding[]; /** Only what this round changed. */ round?: number }) {
  const { diffOf } = useShown()
  return <FileChanges files={changes.files} diffOf={(file) => diffOf(taskId, file, round)} version={version} findings={findings} rest="The branch has all of it." />
}

interface FileChangesProps {
  files: ChangedFile[]
  /** Where Kiln has the lines of one. They are loaded only when it is opened, so a big change stays quick. */
  diffOf: (file: string) => string
  /** Another one loads them again. */
  version: number
  findings?: Finding[]
  /** Where the lines are that are too many to show. */
  rest: string
}

export function FileChanges({ files, diffOf, version, findings = [], rest }: FileChangesProps) {
  return (
    <ul className="flex flex-col gap-2">
      {files.map((file, index) => (
        <FileChange key={file.name} diff={diffOf(file.name)} version={version} file={file} startsOpen={index === 0} findings={findings.filter((finding) => finding.file === file.name)} rest={rest} />
      ))}
    </ul>
  )
}

function FileChange({ diff, version, file, startsOpen, findings, rest }: { diff: string; version: number; file: ChangedFile; startsOpen: boolean; findings: Finding[]; rest: string }) {
  return (
    <li className="min-w-0">
      <Fold
        isFramed
        startsOpen={startsOpen}
        title={
          <>
            <span className="font-mono text-xs">
              {file.before && `${file.before} → `}
              {file.name}
            </span>
            <span className="font-mono text-xs whitespace-nowrap">
              <span className="text-pass">+{file.added}</span> <span className="text-destructive">−{file.removed}</span>
            </span>
            {file.status !== 'changed' && <Badge>{file.status}</Badge>}
            {file.isTest && <Badge>test</Badge>}
            {findings.length > 0 && <Badge variant="changes">{findings.length === 1 ? '1 finding' : `${findings.length} findings`}</Badge>}
          </>
        }
      >
        <Lines isBinary={file.isBinary} diff={diff} version={version} name={file.name} findings={findings} rest={rest} />
      </Fold>
    </li>
  )
}

/** How many lines of one file show at first. */
const AT_FIRST = 400
const COLORS: Record<DiffLine['kind'], string> = { hunk: 'text-live', added: 'bg-pass/10 text-pass', removed: 'bg-destructive/10 text-destructive', same: '' }

function Lines({ diff, version, name, isBinary, findings, rest }: { diff: string; isBinary?: boolean; version: number; name: string; findings: Finding[]; rest: string }) {
  const { data, error } = useDiff(diff, version)
  const [showsAll, setShowsAll] = useState(false)
  const lines = useMemo(() => linesOf(data?.text ?? ''), [data])
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>The changes couldn't be loaded</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }
  if (!data) {
    return (
      <div role="status" aria-label="Loading" className="border-t p-3">
        <Skeleton className="h-16 w-full" />
      </div>
    )
  }
  if (lines.length === 0) return <p className="border-t px-3 py-2 text-sm text-muted-foreground">{isBinary ? "This file isn't text." : 'No line changed.'}</p>
  const shown = showsAll ? lines : lines.slice(0, AT_FIRST)
  const isInside = (finding: Finding) => shown.some(({ line }) => line !== undefined && line === finding.line)
  const elsewhere = findings.filter((finding) => !isInside(finding))
  return (
    <div className="flex flex-col border-t">
      {elsewhere.map((finding) => (
        <Note key={finding.key} finding={finding} />
      ))}
      <div className="overflow-x-auto py-2" tabIndex={0} role="region" aria-label={`Changes in ${name}`}>
        <div className="w-max min-w-full font-mono text-xs leading-5">
          {shown.map(({ kind, text, line }, index) => (
            <div key={index}>
              <div className={cn('flex', COLORS[kind])}>
                <span aria-hidden className="w-12 shrink-0 pr-3 text-right text-muted-foreground select-none">
                  {line}
                </span>
                <span className="pr-3 whitespace-pre">{text || ' '}</span>
              </div>
              {line !== undefined && findings.filter((finding) => finding.line === line).map((finding) => <Note key={finding.key} finding={finding} />)}
            </div>
          ))}
        </div>
      </div>
      {shown.length < lines.length && (
        <div className="border-t p-2">
          <Button variant="outline" size="sm" onClick={() => setShowsAll(true)}>
            Show the other {lines.length - shown.length} lines
          </Button>
        </div>
      )}
      {data.isCut && <p className="border-t px-3 py-2 text-sm text-muted-foreground">The rest is too long to show here. {rest}</p>}
    </div>
  )
}

/** A finding, beside the line it is about. It stays in view when the lines scroll sideways. */
function Note({ finding: { severity, line, problem } }: { finding: Finding }) {
  return (
    <p className="sticky left-0 my-1 w-fit max-w-[min(40rem,80vw)] border-l-2 border-changes bg-card px-3 py-1 font-sans text-sm wrap-anywhere whitespace-normal text-foreground">
      <span className="font-semibold text-changes">
        {severity ?? 'Finding'}
        {line !== undefined && `, line ${line}`}:
      </span>{' '}
      {problem}
    </p>
  )
}
