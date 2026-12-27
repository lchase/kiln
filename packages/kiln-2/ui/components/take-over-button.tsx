import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { handBack, takeOver } from '@/lib/api'

interface TakeOverButtonProps {
  id: number
  /** You have it now, so this gives it back. */
  isTakenOver?: boolean
  onDone?: () => void
}

/** Has Kiln leave the pull request to you, or go on with it. Either can be undone with the other. */
export function TakeOverButton({ id, isTakenOver = false, onDone }: TakeOverButtonProps) {
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string>()

  const send = async () => {
    setSending(true)
    setProblem(undefined)
    try {
      await (isTakenOver ? handBack(id) : takeOver(id))
      onDone?.()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setSending(false)
  }

  return (
    <>
      {problem && (
        <span role="alert" className="text-sm text-destructive wrap-anywhere">
          {problem}
        </span>
      )}
      <Button variant={isTakenOver ? 'default' : 'outline'} disabled={sending} onClick={() => void send()}>
        {isTakenOver ? 'Hand back to Kiln' : 'Take over'}
      </Button>
    </>
  )
}
