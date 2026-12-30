import { useId } from 'react'
import { PickFilter } from '@/components/pick-filter'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useNow, useVersions, type PickedFactory } from '@/lib/api'
import { whenLabel } from '@/lib/task-view'

type Choice = 'now' | 'version' | 'folder'
const CHOICES: [Choice, string][] = [
  ['now', 'Your factory as it is now'],
  ['version', 'An earlier version of it'],
  ['folder', 'Another folder'],
]

/** Asks for a factory. `label` says to somebody who can't see the page what it is for. */
export function FactoryFields({ label, picked, onPick }: { label: string; picked: PickedFactory; onPick: (picked: PickedFactory) => void }) {
  const id = useId()
  const now = useNow(60_000)
  // Newest first. The one that is used now has a choice of its own.
  const versions = useVersions(0).data?.versions.filter(({ isCurrent }) => !isCurrent).toReversed() ?? []
  const choice: Choice = picked.folder !== undefined ? 'folder' : picked.version !== undefined ? 'version' : 'now'
  const choose = (next: Choice) => onPick(next === 'folder' ? { folder: '' } : next === 'version' ? { version: versions[0]!.version } : {})
  return (
    <div className="flex flex-col gap-5 text-sm">
      <RadioGroup value={choice} onValueChange={(next) => choose(next as Choice)} aria-label={label}>
        {CHOICES.filter(([value]) => value !== 'version' || versions.length > 0).map(([value, name]) => (
          <Field key={value} orientation="horizontal">
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <FieldLabel htmlFor={`${id}-${value}`}>{name}</FieldLabel>
          </Field>
        ))}
      </RadioGroup>
      {picked.version !== undefined && (
        <PickFilter label="Version" hasAll={false} options={versions.map((one) => [one.version, `${one.name ?? one.version.slice(0, 7)}${one.since ? `, from ${whenLabel(one.since, now)}` : ''}`])} wanted={picked.version} onChange={(version) => onPick({ version })} />
      )}
      {picked.folder !== undefined && (
        <Field>
          <FieldLabel htmlFor={`${id}-path`}>Folder</FieldLabel>
          <Input id={`${id}-path`} required autoComplete="off" spellCheck={false} placeholder="~/factories/sonnet-review" value={picked.folder} onChange={(event) => onPick({ folder: event.target.value })} aria-describedby={`${id}-path-help`} />
          <FieldDescription id={`${id}-path-help`}>A copy of your factory folder, with what you want to try changed in it.</FieldDescription>
        </Field>
      )}
    </div>
  )
}
