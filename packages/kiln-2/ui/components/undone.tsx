import { useState } from 'react'
import { undoneIn, type HistoryEntry } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { excuseUndone } from '@/lib/api'
import { undoneLabel } from '@/lib/task-view'

/** Says that merged work was undone later. Shows nothing when it wasn't. */
export function UndoneAlert({ id, repo, history }: { id: number; repo: string; history: HistoryEntry[] }) {
  const { undone, isExcused = false } = undoneIn(history)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  if (!undone) return null
  const send = async () => {
    setSending(true)
    setProblem(undefined)
    try {
      await excuseUndone(id, !isExcused)
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }
  return (
    <Alert variant={isExcused ? 'default' : 'changes'}>
      <AlertTitle>This work was undone later</AlertTitle>
      <AlertDescription>
        <p className="wrap-anywhere">
          {undoneLabel(undone)}
          {undone.how === 'reverted' && (
            <>
              {' '}
              <a href={`https://github.com/${repo}/commit/${undone.commit}`} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                See the commit
              </a>
            </>
          )}
        </p>
        <p>{isExcused ? "You said that it wasn't Kiln's fault, so the Results page doesn't count it." : 'The Results page counts it as undone.'}</p>
        {problem && <p className="text-destructive">{problem}</p>}
        <Button variant="outline" size="sm" className="mt-2" disabled={sending} onClick={() => void send()}>
          {isExcused ? 'Count it after all' : "It wasn't Kiln's fault"}
        </Button>
      </AlertDescription>
    </Alert>
  )
}
