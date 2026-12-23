import { useEffect, useId, useState } from 'react'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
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
    <Field className="w-36 md:w-full">
      <FieldLabel htmlFor={id} className="sr-only md:not-sr-only">
        Theme
      </FieldLabel>
      <NativeSelect id={id} value={choice} onChange={(event) => choose(event.target.value)}>
        {[SYSTEM, ...THEMES].map((name) => (
          <NativeSelectOption key={name} value={name}>
            {label(name)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  )
}
