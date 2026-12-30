import { ScaleIcon } from 'lucide-react'
import type { ComparisonNow } from '../../src/comparisons.js'
import { Badge } from '@/components/ui/badge'
import { useNow } from '@/lib/api'
import { progressLabel, setupLabel, STATUS } from '@/lib/comparisons-view'
import { Link } from '@/lib/router'
import { costLabel, whenLabel } from '@/lib/task-view'

/** Shows nothing when there is none. */
export function ComparisonList({ comparisons }: { comparisons: ComparisonNow[] }) {
  const now = useNow(60_000)
  if (comparisons.length === 0) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <ScaleIcon aria-hidden className="size-4" />
        Comparisons
      </h2>
      <ul className="flex flex-col divide-y rounded-md bg-muted/50 text-sm">
        {comparisons.map((comparison) => (
          <li key={comparison.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-4">
            <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
              <Link href={`/comparisons/${comparison.id}`} className="font-semibold wrap-anywhere hover:underline">
                {comparison.changes[0]?.text ?? comparison.set.name}
                {comparison.changes.length > 1 && ` and ${comparison.changes.length - 1} more`}
              </Link>
              <span className="text-xs wrap-anywhere text-muted-foreground">
                {comparison.set.name}, {whenLabel(comparison.createdAt, now)}. {comparison.setups.map(setupLabel).join(' and ')}
              </span>
            </div>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="text-xs text-muted-foreground">{progressLabel(comparison)}</span>
              <span className="font-mono text-xs tabular-nums">{costLabel(comparison.spent)}</span>
              <Badge variant={STATUS[comparison.status].tone}>{STATUS[comparison.status].label}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
