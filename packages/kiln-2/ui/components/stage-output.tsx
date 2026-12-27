import { useState } from 'react'
import { nameLabel } from '../../src/task.js'
import { OutputValue } from '@/components/output-value'
import { Button } from '@/components/ui/button'
import { visitLabel, type StageResult } from '@/lib/task-view'
import { cn } from '@/lib/utils'

/** One thing a stage produced, laid out to read, or as raw JSON. `isAlone` is for a page with nothing below it and
 * the stage's name above it, so it takes all the room it needs. */
export function StageOutput({ visit, name, value, isAlone = false }: StageResult & { isAlone?: boolean }) {
  const [raw, setRaw] = useState(false)
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm">
          <span className="font-semibold">{nameLabel(name)}</span> {!isAlone && <span className="text-muted-foreground">from {visitLabel(visit)}</span>}
        </h3>
        <Button variant="ghost" size="xs" onClick={() => setRaw(!raw)}>
          {raw ? 'Formatted' : 'Raw'}
        </Button>
      </div>
      <div className={cn('rounded-md bg-muted/50 p-4 text-sm', !isAlone && 'max-h-96 overflow-auto')} tabIndex={isAlone ? undefined : 0}>
        {raw ? (
          <pre className="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
        ) : (
          <OutputValue value={value} />
        )}
      </div>
    </section>
  )
}
