import type { PlanStep } from '../../src/plan.js'

export const NODE = { width: 208, height: 60 }
const GAP = { x: 56, y: 12 }
/** The height that a line gets where it passes a step. */
const PASSING = 12

export interface PlanLayout {
  /** The left top corner of every box, by key. */
  places: Map<string, { x: number; y: number }>
  /** From what comes first to what waits for it. */
  lines: { from: string; to: string; path: string }[]
  width: number
  height: number
}

/** One column for each step. `blockers` gives what a ticket waits for, and `needsRelease` whether it needs more of that than a merge. No line runs behind a box, where it would seem to end or start. */
export function layOut(steps: PlanStep[], blockers: (key: string) => string[], needsRelease: (from: string, to: string) => boolean = () => false): PlanLayout {
  const keysOf = ({ tickets, outside }: PlanStep) => [...tickets.map(({ key }) => key), ...outside]
  const columnOf = new Map(steps.flatMap((step, column) => keysOf(step).map((key) => [key, column] as const)))

  /** Everything that comes before each one, at any distance. A step only waits for earlier ones, so those are known by then. */
  const before = new Map<string, Set<string>>()
  for (const { tickets } of steps) for (const { key } of tickets) before.set(key, new Set(blockers(key).flatMap((other) => [other, ...(before.get(other) ?? [])])))
  const links = steps.flatMap(({ tickets }) =>
    tickets.flatMap(({ key: to }) => {
      const all = blockers(to).filter((from) => columnOf.has(from))
      // A line that another way already implies only adds clutter. The list of tickets names them all.
      return all.filter((from) => needsRelease(from, to) || !all.some((other) => other !== from && before.get(other)?.has(from))).map((from) => ({ from, to }))
    }),
  )
  const lastColumn = new Map<string, number>()
  for (const { from, to } of links) lastColumn.set(from, Math.max(lastColumn.get(from) ?? 0, columnOf.get(to)!))

  const places: PlanLayout['places'] = new Map()
  /** For each column, the height at which the lines from a ticket are there. */
  const heights: Map<string, number>[] = []
  let height = 0
  steps.forEach((step, column) => {
    const passing = [...lastColumn].filter(([key, last]) => columnOf.get(key)! < column && last > column).map(([key]) => key)
    const items = [...keysOf(step).map((key) => ({ key, isBox: true })), ...passing.map((key) => ({ key, isBox: false }))]
    // Close to what it waits for, so that fewer lines cross.
    const earlier = heights[column - 1]
    const pull = ({ key, isBox }: (typeof items)[number]) => {
      const known = (isBox ? blockers(key) : [key]).flatMap((other) => earlier?.get(other) ?? [])
      return known.reduce((sum, at) => sum + at, 0) / (known.length || 1)
    }
    if (earlier) items.sort((a, b) => pull(a) - pull(b))
    const middles = new Map<string, number>()
    let y = 0
    for (const { key, isBox } of items) {
      const own = isBox ? NODE.height : PASSING
      if (isBox) places.set(key, { x: column * (NODE.width + GAP.x), y })
      middles.set(key, y + own / 2)
      y += own + GAP.y
    }
    heights.push(middles)
    height = Math.max(height, y - GAP.y)
  })

  const lines = links.map(({ from, to }) => {
    const [start, end] = [columnOf.get(from)!, columnOf.get(to)!]
    let path = `M${places.get(from)!.x + NODE.width},${heights[start]!.get(from)}`
    let y = heights[start]!.get(from)!
    for (let column = start + 1; column <= end; column++) {
      const x = column * (NODE.width + GAP.x)
      const next = heights[column]!.get(column === end ? to : from)!
      path += ` C${x - GAP.x / 2},${y} ${x - GAP.x / 2},${next} ${x},${next}${column < end ? ` H${x + NODE.width}` : ''}`
      y = next
    }
    return { from, to, path }
  })
  return { places, lines, width: steps.length * (NODE.width + GAP.x) - GAP.x, height }
}

/** What the page calls a step. */
export const stepLabel = (at: number, isApproved: boolean) => (at === 0 && !isApproved ? 'Can start now' : `Step ${at + 1}`)
