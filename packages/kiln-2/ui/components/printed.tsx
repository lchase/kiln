import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'

/** What a command printed. `fromEnd` shows its end first, for a long one that failed. */
export function Printed({ text, className, fromEnd = false }: { text: string; className?: string; fromEnd?: boolean }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (fromEnd && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [fromEnd, text])
  return (
    <pre ref={box} className={cn('max-h-96 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-foreground', className)} tabIndex={0}>
      {text || 'It printed nothing.'}
    </pre>
  )
}
