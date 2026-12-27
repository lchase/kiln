import { useState, type MouseEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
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
  const [isOpen, setOpen] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [problem, setProblem] = useState<string>()

  const cancel = async (event: MouseEvent) => {
    // The dialog stays until it is known whether this worked.
    event.preventDefault()
    setStopping(true)
    setProblem(undefined)
    try {
      await cancelTask(id)
      setOpen(false)
      onCancelled?.()
    } catch (err) {
      setProblem((err as Error).message)
    }
    setStopping(false)
  }

  const show = (next: boolean) => {
    setProblem(undefined)
    setOpen(next)
  }

  return (
    <AlertDialog open={isOpen} onOpenChange={show}>
      <AlertDialogTrigger asChild>
        <Button variant="outline">{label}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop this task for good?</AlertDialogTitle>
          <AlertDialogDescription>It can't be started again. You can still look at what it did.</AlertDialogDescription>
        </AlertDialogHeader>
        {problem && (
          <Alert variant="destructive">
            <AlertTitle>The task wasn't stopped</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={stopping}>Keep going</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={stopping} onClick={(event) => void cancel(event)}>
            {stopping ? 'Stopping' : 'Stop task'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
