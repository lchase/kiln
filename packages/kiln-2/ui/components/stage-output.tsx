import { visitLabel, type StageResult } from '@/lib/task-view'

/** One thing a stage produced. */
export function StageOutput({ visit, name, value }: StageResult) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm">
        <span className="font-mono">{name}</span> <span className="text-muted-foreground">from {visitLabel(visit)}</span>
      </h3>
      <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap" tabIndex={0}>
        {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
      </pre>
    </section>
  )
}
