import { checkLabel } from '../../src/task.js'
import { compareChecks, type ComparedCheck, type UpdateTest } from '../../src/update.js'
import { Fold } from '@/components/fold'
import { Printed } from '@/components/printed'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import type { Tone } from '@/lib/task-view'

const VERDICTS: Record<ComparedCheck['verdict'], { label: string; tone: Tone }> = {
  passes: { label: 'Passes', tone: 'pass' },
  broken: { label: 'Broken by the update', tone: 'destructive' },
  'failed before': { label: 'Fails without it too', tone: 'outline' },
  unclear: { label: "Can't tell why it fails", tone: 'changes' },
}

/** What a dependency update does to the repository's checks. */
export function UpdateResult({ test, into }: { test: UpdateTest; into: string }) {
  const { commit, main, hasConflicts } = test
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">The repository's checks with this update</h2>
        <p className="text-sm text-muted-foreground">
          Kiln ran them on commit {commit.slice(0, 7)} {hasConflicts ? 'as it is' : `together with ${into} at ${main.slice(0, 7)}`}. What fails is tried without the update too.
        </p>
      </div>
      {hasConflicts && (
        <Alert variant="changes">
          <AlertTitle>It conflicts with {into}</AlertTitle>
          <AlertDescription>So Kiln compared it with the older code that it was made for. Once the bot has brought it up to date, Kiln tests it again.</AlertDescription>
        </Alert>
      )}
      <ul className="flex flex-col gap-2">
        {compareChecks(test).map(({ verdict, withUpdate, without }) => (
          <li key={withUpdate.command} className="min-w-0">
            <Fold
              isFramed
              startsOpen={verdict === 'broken' || verdict === 'unclear'}
              title={
                <>
                  <code className="font-mono text-xs">{withUpdate.command}</code>
                  {withUpdate.isSetup && <span className="text-xs text-muted-foreground">setup</span>}
                  <Badge variant={VERDICTS[verdict].tone}>{VERDICTS[verdict].label}</Badge>
                </>
              }
            >
              <Printed text={withUpdate.output} className="rounded-t-none border-t" />
              {without && without.exitCode !== 0 && (
                <div className="border-t px-3 py-2">
                  <Fold
                    title={
                      <span>
                        {without.isSetup && !withUpdate.isSetup ? 'The setup without the update' : 'Without the update'}: {checkLabel(without)}
                      </span>
                    }
                  >
                    <Printed text={without.output} className="mt-2" />
                  </Fold>
                </div>
              )}
            </Fold>
          </li>
        ))}
      </ul>
    </section>
  )
}
