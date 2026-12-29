import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

/** From these shares on, a limit gets a color. */
const FILLING = 0.75
const NEARLY_USED = 0.9

export type LimitTone = 'normal' | 'filling' | 'nearlyUsed'

export const limitTone = (used: number): LimitTone => (used >= NEARLY_USED ? 'nearlyUsed' : used >= FILLING ? 'filling' : 'normal')

const BAR: Record<LimitTone, string> = {
  normal: '[&>[data-slot=progress-indicator]]:bg-muted-foreground',
  filling: '[&>[data-slot=progress-indicator]]:bg-changes',
  nearlyUsed: '[&>[data-slot=progress-indicator]]:bg-destructive',
}

/** How much of a limit is used, from 0 to 1. Yellow as it fills up, and red when little or nothing is left. */
export function LimitBar({ used, label, className }: { used: number; label: string; className?: string }) {
  return <Progress value={Math.min(100, used * 100)} aria-label={label} className={cn('h-1 bg-muted', BAR[limitTone(used)], className)} />
}
