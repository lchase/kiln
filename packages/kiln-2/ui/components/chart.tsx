import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from '@/lib/router'
import { ceilingOf } from '@/lib/results-view'
import { cn } from '@/lib/utils'

/** `usual` is most of it, and `notable` the part to look at. They have the same color in every chart. */
export type Series = 'usual' | 'notable'
const FILLS: Record<Series, string> = { usual: 'bg-chart-usual', notable: 'bg-chart-notable' }

export interface Column {
  /** When it was, such as `Dec 3`. */
  label: string
  usual: number
  notable: number
}

interface ColumnsProps {
  /** What it shows, for a screen reader. */
  label: string
  columns: Column[]
  names: Record<Series, string>
  format: (value: number) => string
  /** Counts have no halves. */
  isWhole?: boolean
}

/** One column for each stretch of time. The arrow keys go through them. */
export function Columns({ label, columns, names, format, isWhole = false }: ColumnsProps) {
  const [active, setActive] = useState<number>()
  const top = ceilingOf(Math.max(...columns.map(({ usual, notable }) => usual + notable)), isWhole)
  const shown = active === undefined ? undefined : columns[active]
  const move = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    setActive((before) => Math.min(columns.length - 1, Math.max(0, (before ?? columns.length) + step)))
  }
  return (
    <figure className="flex flex-col gap-2">
      <Legend names={names} />
      <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-muted-foreground">
        <div aria-hidden className="relative w-12 text-right tabular-nums">
          {[1, 0.5, 0].filter((part) => !isWhole || Number.isInteger(top * part)).map((part) => (
            <span key={part} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - part) * 100}%` }}>
              {format(top * part)}
            </span>
          ))}
        </div>
        <div
          role="group"
          aria-label={`${label}. Use the arrow keys to go through it.`}
          tabIndex={0}
          className="relative h-36 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onKeyDown={move}
          onFocus={() => setActive((before) => before ?? columns.length - 1)}
          onBlur={() => setActive(undefined)}
          onPointerLeave={() => setActive(undefined)}
        >
          {[0, 50, 100].map((at) => (
            <div key={at} aria-hidden className="absolute inset-x-0 border-t" style={{ top: `${at}%` }} />
          ))}
          <div aria-hidden className="absolute inset-0 flex">
            {columns.map(({ usual, notable }, index) => (
              <div key={index} className={cn('flex h-full min-w-0 flex-1 flex-col justify-end gap-0.5 px-px', active !== undefined && active !== index && 'opacity-50')} onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)}>
                {notable > 0 && <Part series="notable" share={notable / top} isEnd />}
                {usual > 0 && <Part series="usual" share={usual / top} isEnd={notable === 0} />}
              </div>
            ))}
          </div>
          {shown && active !== undefined && (
            <Readout at={(active + 0.5) / columns.length}>
              <span className="text-muted-foreground">{shown.label}</span>
              {shown.usual + shown.notable === 0 && <span>Nothing ended</span>}
              {(['usual', 'notable'] as const).map(
                (series) =>
                  shown[series] > 0 && (
                    <span key={series} className="flex items-center gap-2">
                      <span aria-hidden className={cn('h-0.5 w-3', FILLS[series])} />
                      <span>
                        <strong className="font-semibold">{format(shown[series])}</strong> <span className="text-muted-foreground">{names[series].toLowerCase()}</span>
                      </span>
                    </span>
                  ),
              )}
            </Readout>
          )}
        </div>
        <div aria-hidden className="col-start-2 flex justify-between pt-1">
          <span>{columns[0]?.label}</span>
          <span>{columns.at(-1)?.label}</span>
        </div>
      </div>
    </figure>
  )
}

function Part({ series, share, isEnd }: { series: Series; share: number; isEnd: boolean }) {
  // However little it was, it has to show.
  return <div className={cn('mx-auto min-h-0.5 w-full max-w-6', FILLS[series], isEnd && 'rounded-t-sm')} style={{ height: `${share * 100}%` }} />
}

/** Beside the column at `at`, from 0 to 1, and always inside the chart. */
function Readout({ at, children }: { at: number; children: ReactNode }) {
  return (
    <div role="status" className="pointer-events-none absolute bottom-full z-10 mb-1 flex w-max flex-col gap-0.5 rounded-md border bg-popover px-3 py-2 text-popover-foreground tabular-nums" style={{ left: `${at * 100}%`, transform: `translateX(-${at * 100}%)` }}>
      {children}
    </div>
  )
}

export function Legend({ names }: { names: Record<Series, string> }) {
  return (
    <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {(['usual', 'notable'] as const).map((series) => (
        <span key={series} className="flex items-center gap-2">
          <span aria-hidden className={cn('size-2.5 rounded-xs', FILLS[series])} />
          {names[series]}
        </span>
      ))}
    </figcaption>
  )
}

export interface Bar {
  key: string | number
  name: string
  href?: string
  usual: number
  notable: number
  value: string
  /** What each part is, for whoever points at it or can't see it. */
  about?: string
}

/** One bar for each thing, on one scale. */
export function Bars({ bars, names }: { bars: Bar[]; names?: Record<Series, string> }) {
  const top = Math.max(...bars.map(({ usual, notable }) => usual + notable)) || 1
  return (
    <figure className="flex flex-col gap-3">
      {names && <Legend names={names} />}
      <ul className="flex flex-col gap-3 text-sm">
        {bars.map(({ key, name, href, usual, notable, value, about }) => (
          <li key={key} title={about} className="flex flex-col gap-1">
            <span className="flex items-baseline justify-between gap-4">
              {href ? (
                <Link href={href} className="min-w-0 truncate hover:underline">
                  {name}
                </Link>
              ) : (
                <span className="min-w-0 truncate">{name}</span>
              )}
              <span className="shrink-0 tabular-nums">{value}</span>
            </span>
            {about && <span className="sr-only">{about}</span>}
            <span aria-hidden className="flex h-2 gap-0.5">
              {usual > 0 && <span className={cn('min-w-0.5', FILLS.usual, notable === 0 && 'rounded-r-sm')} style={{ width: `${(usual / top) * 100}%` }} />}
              {notable > 0 && <span className={cn('min-w-0.5 rounded-r-sm', FILLS.notable)} style={{ width: `${(notable / top) * 100}%` }} />}
              {usual + notable === 0 && <span className="w-px bg-border" />}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  )
}
