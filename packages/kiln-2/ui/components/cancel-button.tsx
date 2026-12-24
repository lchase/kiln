import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { cancelTask } from '@/lib/api'

interface CancelButtonProps {
  id: number
  label?: string
  /** Called once the task has ended. */
  onCancelled?: () => void
}

/** Stopping can't be undone, so it asks once more. */
export function CancelButton({ id, label = 'Cancel task', onCancelled }: CancelButtonProps) {
  const [step, setStep] = useState<'idle' | 'asking' | 'stopping'>('idle')
  const [problem, setProblem] = useState<string>()

  const cancel = () => {
    setStep('stopping')
    setProblem(undefined)
    cancelTask(id).then(onCancelled, (err: Error) => {
      setProblem(err.message)
      setStep('idle')
    })
  }

  if (step === 'idle') {
    return (
      <>
        {problem && <span className="text-sm text-destructive">{problem}</span>}
        <Button variant="outline" onClick={() => setStep('asking')}>
          {label}
        </Button>
      </>
    )
  }
  return (
    <>
      <span className="text-sm">Stop it for good?</span>
      <Button variant="outline" disabled={step === 'stopping'} onClick={() => setStep('idle')}>
        Keep going
      </Button>
      <Button autoFocus disabled={step === 'stopping'} onClick={cancel}>
        {step === 'stopping' ? 'Stopping' : 'Stop task'}
      </Button>
    </>
  )
}
