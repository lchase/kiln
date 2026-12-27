import { useEffect, useRef } from 'react'
import { reasonParts } from '@/lib/task-view'

/** Why something went wrong. What a command printed is kept apart, so that it can't push the rest off the page. */
export function Reason({ text }: { text: string }) {
  const { words, printed } = reasonParts(text)
  const box = useRef<HTMLPreElement>(null)
  // Errors come last.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [printed])
  return (
    <>
      <span className="wrap-anywhere whitespace-pre-line">{words}</span>
      {printed && (
        <pre ref={box} className="mt-2 max-h-60 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap" tabIndex={0}>
          {printed}
        </pre>
      )}
    </>
  )
}
