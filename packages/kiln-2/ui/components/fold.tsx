import type { ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

interface FoldProps {
  title: ReactNode
  startsOpen?: boolean
  /** With a frame around it, for one that stands on its own. */
  isFramed?: boolean
  children: ReactNode
}

/** Something to open when you want it. What is inside is only drawn, and loaded, while it is open. */
export function Fold({ title, startsOpen = false, isFramed = false, children }: FoldProps) {
  return (
    <Collapsible defaultOpen={startsOpen} className={cn('w-full min-w-0 text-sm', isFramed && 'rounded-md border')}>
      <CollapsibleTrigger
        className={cn(
          'group/fold flex w-full items-start gap-2 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
          isFramed ? 'px-3 py-2 hover:bg-accent/50' : 'hover:text-foreground',
        )}
      >
        <ChevronRightIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/fold:rotate-90" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">{title}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}
