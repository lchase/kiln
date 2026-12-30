import { useId } from 'react'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

/** No option may have this key. */
const ALL = 'all'

interface PickFilterProps {
  label: string
  /** By key, with what they are called. */
  options: [string, string][]
  wanted?: string
  onChange: (key: string | undefined) => void
  /** What it is called when nothing is left out. */
  all?: string
  /** Shows when `wanted` is none of the options. */
  unknown?: string
}

/** Leaves only one kind of something on the page. */
export function PickFilter({ label, options, wanted, onChange, all = 'All', unknown = 'Another kind' }: PickFilterProps) {
  const id = useId()
  return (
    <Field orientation="horizontal" className="w-auto items-center">
      <FieldLabel htmlFor={id} className="flex-none self-center">{label}</FieldLabel>
      <Select value={wanted ?? ALL} onValueChange={(key) => onChange(key === ALL ? undefined : key)}>
        <SelectTrigger id={id} className="w-52">
          <SelectValue placeholder={unknown} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value={ALL}>{all}</SelectItem>
            {options.map(([key, name]) => (
              <SelectItem key={key} value={key}>
                {name}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}
