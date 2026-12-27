import { useState } from 'react'
import type { PlanPause } from '../../src/task.js'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { goOnNow, useNow } from '@/lib/api'
import { pauseLabel } from '@/lib/task-view'

/** Why no agent starts for now, and when that is over. */
export function LimitAlert({ pause }: { pause: PlanPause }) {
  const { title, text } = pauseLabel(pause, useNow(60_000))
  const [isSent, setSent] = useState(false)
  const [error, setError] = useState<string>()
  const send = async () => {
    setSent(true)
    setError(undefined)
    try {
      await goOnNow()
      // By then this is gone, unless the limit was hit again.
      setTimeout(() => setSent(false), 15_000)
    } catch (err) {
      setSent(false)
      setError((err as Error).message)
    }
  }
  return (
    <Alert variant="changes">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>{text}</p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="outline" size="sm" disabled={isSent} onClick={() => void send()}>
            Go on now
          </Button>
          <span>Only helps when you have usage left again, for example because you bought more.</span>
        </div>
        {error && <p role="alert">{error}</p>}
      </AlertDescription>
    </Alert>
  )
}
