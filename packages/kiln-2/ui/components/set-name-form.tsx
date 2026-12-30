import { useId, useState, type FormEvent } from 'react'
import { MAX_SET_NAME } from '../../src/past-tasks.js'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

interface SetNameFormProps {
  label: string
  name?: string
  action: string
  /** Throws with the reason when Kiln refuses the name. */
  onSave: (name: string) => Promise<void>
  onCancel?: () => void
}

/** Names a set of tasks, a new one or one that is there. */
export function SetNameForm({ label, name = '', action, onSave, onCancel }: SetNameFormProps) {
  const id = useId()
  const [text, setText] = useState(name)
  const [error, setError] = useState<string>()
  const [isSaving, setSaving] = useState(false)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(undefined)
    try {
      await onSave(text.trim())
      setText(name)
    } catch (err) {
      setError((err as Error).message)
    }
    setSaving(false)
  }
  return (
    <form onSubmit={(event) => void save(event)} className="max-w-xl">
      <Field data-invalid={error !== undefined || undefined}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <div className="flex flex-wrap gap-2">
          <Input id={id} autoComplete="off" value={text} maxLength={MAX_SET_NAME} placeholder="Such as: small fixes in npkn" aria-invalid={error !== undefined || undefined} onChange={(event) => setText(event.target.value)} className="min-w-0 flex-1 basis-48" />
          <Button type="submit" variant="outline" disabled={isSaving || text.trim() === '' || text.trim() === name}>
            {action}
          </Button>
          {onCancel && (
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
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
