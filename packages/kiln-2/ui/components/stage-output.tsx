import { useState } from 'react'
import { OutputValue } from '@/components/output-value'
import { Button } from '@/components/ui/button'
import { visitLabel, type StageResult } from '@/lib/task-view'

/** One thing a stage produced, laid out to read, or as raw JSON. */
export function StageOutput({ visit, name, value }: StageResult) {
  const [raw, setRaw] = useState(false)
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm">
          <span className="font-mono">{name}</span> <span className="text-muted-foreground">from {visitLabel(visit)}</span>
        </h3>
        <Button variant="ghost" size="xs" aria-pressed={raw} onClick={() => setRaw(!raw)}>
          Raw JSON
        </Button>
      </div>
      {raw ? (
        <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap" tabIndex={0}>
          {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
        </pre>
      ) : (
        <div className="max-h-96 overflow-auto rounded-md bg-muted/50 p-3 text-sm" tabIndex={0}>
          <OutputValue value={value} />
        </div>
      )}
    </section>
  )
}
