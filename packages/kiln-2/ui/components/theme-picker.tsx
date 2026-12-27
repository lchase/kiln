import { useEffect, useId, useState } from 'react'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { applyChoice, savedChoice, saveChoice } from '@/lib/theme'
import { SYSTEM } from '@/lib/theme-choice'
import { THEMES } from '@/themes'

const label = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

export function ThemePicker() {
  const id = useId()
  const [choice, setChoice] = useState(() => savedChoice(THEMES))
  useEffect(() => applyChoice(choice), [choice])

  const choose = (next: string) => {
    saveChoice(next)
    setChoice(next)
  }

  return (
    <Field>
      <FieldLabel htmlFor={id}>Theme</FieldLabel>
      <Select value={choice} onValueChange={choose}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {[SYSTEM, ...THEMES].map((name) => (
              <SelectItem key={name} value={name}>
                {label(name)}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}
