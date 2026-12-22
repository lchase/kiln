import { useEffect, useState } from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { applyChoice, savedChoice, saveChoice } from '@/lib/theme'
import { SYSTEM } from '@/lib/theme-choice'
import { THEMES } from '@/themes'

const label = (name: string) => name.charAt(0).toUpperCase() + name.slice(1)

export function ThemePicker() {
  const [choice, setChoice] = useState(() => savedChoice(THEMES))
  useEffect(() => applyChoice(choice), [choice])

  // Pressing the selected item gives '', which would leave no theme chosen.
  const choose = (next: string) => {
    if (next === '') return
    saveChoice(next)
    setChoice(next)
  }

  return (
    <ToggleGroup type="single" variant="outline" size="sm" aria-label="Theme" value={choice} onValueChange={choose}>
      {[SYSTEM, ...THEMES].map((name) => (
        <ToggleGroupItem key={name} value={name}>
          {label(name)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
