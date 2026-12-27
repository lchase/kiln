import { cn } from '@/lib/utils'

/** What a command printed. */
export function Printed({ text, className }: { text: string; className?: string }) {
  return (
    <pre className={cn('max-h-96 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-foreground', className)} tabIndex={0}>
      {text || 'It printed nothing.'}
    </pre>
  )
}
