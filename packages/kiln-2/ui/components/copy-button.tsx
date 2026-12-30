import { useState } from 'react'
import { CheckIcon, CopyIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** Copies a prompt that stands in a text field, so that you can also do it yourself when the browser refuses. */
export function CopyButton({ text, onProblem }: { text: string; onProblem: (problem: string) => void }) {
  const [isCopied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      onProblem("The browser didn't let Kiln copy the text. Select it and copy it yourself.")
    }
  }
  return (
    <Button variant="outline" onClick={() => void copy()}>
      {isCopied ? <CheckIcon data-icon="inline-start" aria-hidden /> : <CopyIcon data-icon="inline-start" aria-hidden />}
      {isCopied ? 'Copied' : 'Copy prompt'}
    </Button>
  )
}
