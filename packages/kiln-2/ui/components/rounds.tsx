import type { TaskDetails } from '../../src/task.js'
import { ChangedTests } from '@/components/checks'
import { Fold } from '@/components/fold'
import { Markdown } from '@/components/markdown'
import { StageOutput } from '@/components/stage-output'
import { Badge } from '@/components/ui/badge'
import { outputsOf, roundsOf, shorten } from '@/lib/task-view'

/** Each round on the pull request: what it was for, what it changed, and what came of it. */
export function RoundList({ details }: { details: Pick<TaskDetails, 'task' | 'history'> }) {
  return (
    <ol className="flex flex-col gap-3">
      {roundsOf(details).map(({ round, reason, note, change, link, result, visit, testChanges, answers }) => (
        <li key={round} className="flex min-w-0 flex-col gap-3 rounded-md border p-3 text-sm">
          <h4 className="font-semibold">Round {round}</h4>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 wrap-anywhere">
            <dt className="text-muted-foreground">Reason</dt>
            <dd>{reason}</dd>
            {note && (
              <>
                <dt className="text-muted-foreground">Your note</dt>
                <dd>{note}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Change</dt>
            <dd>
              {change}
              {link && (
                <>
                  {' '}
                  <a href={link} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                    See it on GitHub
                  </a>
                </>
              )}
            </dd>
            <dt className="text-muted-foreground">Result</dt>
            <dd>{result}</dd>
          </dl>
          {answers.length > 0 && (
            <Fold title={answers.length === 1 ? 'Its answer to 1 comment' : `Its answers to ${answers.length} comments`}>
              <ul className="mt-2 flex flex-col gap-3">
                {answers.map(({ comment, file, line, url, by, said, fixed, reply }) => (
                  <li key={comment} className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Badge variant={fixed ? 'pass' : 'outline'}>{fixed ? 'Fixed' : 'Declined'}</Badge>
                      {file && (
                        <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                          <code className="font-mono text-xs wrap-anywhere">
                            {file}
                            {line !== undefined && `:${line}`}
                          </code>
                        </a>
                      )}
                    </div>
                    {said && (
                      <span className="text-muted-foreground wrap-anywhere">
                        {by}: {shorten(said)}
                      </span>
                    )}
                    <Markdown text={reply} />
                  </li>
                ))}
              </ul>
            </Fold>
          )}
          {testChanges && <ChangedTests changes={testChanges} what={`Round ${round}`} />}
          {visit && (
            <Fold title="What the agent says about it">
              <div className="mt-2 flex flex-col gap-3">
                {outputsOf(details.history, visit).map((output) => (
                  <StageOutput key={output.name} {...output} />
                ))}
              </div>
            </Fold>
          )}
        </li>
      ))}
    </ol>
  )
}
