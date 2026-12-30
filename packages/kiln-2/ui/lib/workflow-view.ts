// The Workflow page without React, so tests can call it directly.
import { FOREMAN, isFinal, nameLabel, type TaskSummary } from '../../src/task.js'
import type { DrawnGroup, DrawnRoute, DrawnStage, Way } from '../../src/workflow.js'

export const ROUND = 'round'
/** The places in a drawing that are no stage. A stage can't have a name with a colon. */
const START = ':start'
const END = ':end'

export const wayLabel = ({ key, automations }: Pick<Way, 'key' | 'automations'>): string => {
  if (key === 'start') return 'New tasks'
  return key === ROUND ? 'A round on a pull request' : automations.map(nameLabel).join(', ')
}

/** The Workflow page for tasks that begin at this stage, or at the start. */
export const wayHref = (stage?: string) => (stage === undefined ? '/workflow' : `/workflow?${new URLSearchParams({ from: stage })}`)

export const stageLabel = ({ name, displayName }: Pick<DrawnStage, 'name' | 'displayName'>) => displayName ?? nameLabel(name)

/** What a route to `end` stands for. */
function endOf({ pullRequest, outcome }: DrawnRoute): string {
  return pullRequest === false ? (outcome ?? 'No pull request') : ''
}

/** Where a route leads, in words. */
export function targetLabel(route: DrawnRoute, group: DrawnGroup, around: string | undefined, way: string): string {
  if (route.to !== 'end') return stageLabel(group.stages.find(({ name }) => name === route.to) ?? { name: route.to })
  return around === undefined ? endLabel(endOf(route), way) : `End of ${around}`
}

const endLabel = (end: string, way: string) => end || (way === ROUND ? 'End of the round' : 'Pull request')

/** A stage by its path, such as `delivery/build`, with the group that it is in. */
export function findStage(group: DrawnGroup, path: string, around?: string): { stage: DrawnStage; group: DrawnGroup; around?: string } | undefined {
  const [first, ...rest] = path.split('/')
  const stage = group.stages.find(({ name }) => name === first)
  if (!stage || rest.length === 0) return stage && { stage, group, around }
  return stage.group && findStage(stage.group, rest.join('/'), stageLabel(stage))
}

/** Which way a task goes, and its place there. Undefined when it is over, or no stage is for it. */
export function placeOf({ state, visit, automation }: Pick<TaskSummary, 'state' | 'visit' | 'automation'>, ways: Way[]): { way: string; path?: string } | undefined {
  if (isFinal(state)) return undefined
  const parts = visit?.split('/').map((part) => part.split('#')[0]!) ?? []
  if (parts[0] === ROUND && state !== 'in_review') {
    const way = ways.find(({ key }) => key === ROUND)
    return { way: ROUND, path: way && existing(way.group, parts.slice(1)) }
  }
  const way = ways.find(({ key, automations }) => (automation === undefined ? key === 'start' : automations.includes(automation)))
  if (!way) return visit === undefined ? undefined : { way: 'start' }
  if (state === 'in_review') return { way: way.key, path: END }
  return { way: way.key, path: parts.length === 0 ? START : existing(way.group, parts) }
}

/** The path when this version still has it. While the foreman chooses, the work is in the group that it leads. */
function existing(group: DrawnGroup, parts: string[]): string | undefined {
  const path = (parts.at(-1) === FOREMAN ? parts.slice(0, -1) : parts).join('/')
  if (path === '') return START
  return findStage(group, path) ? path : undefined
}

export const NODE = { width: 236, height: 56 }
/** A line more, for the approval. */
const WITH_APPROVAL = 76
const PILL = { width: 168, height: 30 }
const GAP = 26
const LANE = 14
const PADDING = 16
const GROUP_HEADER = 44

export interface Box {
  /** The path of a stage. The others have `:start` or `:end` at the end, and an outcome behind that. */
  path: string
  kind: 'stage' | 'group' | 'start' | 'end'
  label: string
  stage?: DrawnStage
  x: number
  y: number
  width: number
  height: number
}

type Point = [x: number, y: number]

export interface Line {
  from: string
  to: string
  /** The foreman decides whether work goes this way. */
  isJudged: boolean
  /** Its corners. The last one is where the arrow points. */
  points: Point[]
}

export interface Drawing {
  boxes: Box[]
  lines: Line[]
  width: number
  height: number
}

/**
 * Draws a way from top to bottom, one stage under the other. What goes on to the next one is a short arrow. What skips some runs down on
 * the right, and what goes back runs up on the left. Lines to the same place share a lane, so they never run behind a box.
 */
export const drawWay = ({ key, group }: Way): Drawing => drawGroup(group, '', undefined, key)

function drawGroup(group: DrawnGroup, prefix: string, around: string | undefined, way: string): Drawing {
  const pill = (kind: 'start' | 'end', suffix: string, label: string): Drawing => ({ boxes: [{ path: `${prefix}${suffix}`, kind, label, x: 0, y: 0, ...PILL }], lines: [], ...PILL })
  const ends = around === undefined ? [...new Set([...group.start, ...group.stages.flatMap(({ routes }) => routes)].filter(({ to }) => to === 'end').map(endOf))].sort((a, b) => Number(a !== '') - Number(b !== '')) : ['']
  const items: Drawing[] = group.stages.map((stage) => drawStage(stage, prefix, way))
  if (!group.parallel) {
    items.unshift(pill('start', START, around === undefined ? 'Start' : `Start of ${around}`))
    items.push(...ends.map((end) => pill('end', END + end, around === undefined ? endLabel(end, way) : `End of ${around}`)))
  }

  const column = Math.max(...items.map(({ width }) => width))
  let y = 0
  const rows = items.map((item) => {
    const row = { path: item.boxes[0]!.path, x: (column - item.width) / 2, y, width: item.width, height: item.height, isPill: item.boxes[0]!.kind === 'start' || item.boxes[0]!.kind === 'end' }
    y += item.height + GAP
    return row
  })
  const routes = group.parallel ? [] : [{ from: `${prefix}${START}`, to: group.start }, ...group.stages.map(({ name, routes }) => ({ from: `${prefix}${name}`, to: routes }))]
  const links = routes.flatMap(({ from, to }) => to.map((route) => ({ from: rows.findIndex(({ path }) => path === from), to: rows.findIndex(({ path }) => path === `${prefix}${route.to === 'end' ? END + (around === undefined ? endOf(route) : '') : route.to}`), isJudged: route.how === 'foreman' })))
  const { lines, left, right } = drawLines(rows, links.filter(({ to }) => to >= 0), column)

  const moved = items.map((item, at) => move(item, rows[at]!.x + left, rows[at]!.y))
  return {
    boxes: moved.flatMap(({ boxes }) => boxes),
    lines: [...lines.map((line) => moveLine(line, left, 0)), ...moved.flatMap(({ lines }) => lines)],
    width: left + column + right,
    height: y - GAP,
  }
}

function drawStage(stage: DrawnStage, prefix: string, way: string): Drawing {
  const path = `${prefix}${stage.name}`
  const label = stageLabel(stage)
  if (!stage.group) {
    const size = { ...NODE, height: stage.approvals.length > 0 ? WITH_APPROVAL : NODE.height }
    return { boxes: [{ path, kind: 'stage', label, stage, x: 0, y: 0, ...size }], lines: [], ...size }
  }
  const inside = move(drawGroup(stage.group, `${path}/`, label, way), PADDING, GROUP_HEADER + PADDING)
  const size = { width: inside.width + 2 * PADDING, height: inside.height + GROUP_HEADER + 2 * PADDING }
  // The group comes first, so that what is inside lies on top of it.
  return { boxes: [{ path, kind: 'group', label, stage, x: 0, y: 0, ...size }, ...inside.boxes], lines: inside.lines, ...size }
}

interface Row {
  path: string
  x: number
  y: number
  width: number
  height: number
  isPill: boolean
}

/** Every line of one group, and how much room the lanes need on both sides of its column. */
function drawLines(rows: Row[], links: { from: number; to: number; isJudged: boolean }[], column: number): { lines: Line[]; left: number; right: number } {
  const straight = new Map<string, Line>()
  /** All lines on one side to the same place, of the same kind. */
  const trunks = new Map<string, { to: number; isJudged: boolean; isBack: boolean; from: Set<number> }>()
  for (const { from, to, isJudged } of links) {
    const [a, b] = [rows[from]!, rows[to]!]
    if (to === from + 1) {
      const key = `${a.path} ${b.path}`
      const x = column / 2
      // A fixed rule may lead there besides the foreman's choice.
      if (straight.get(key)?.isJudged !== false) straight.set(key, { from: a.path, to: b.path, isJudged, points: [[x, a.y + a.height], [x, b.y]] })
      continue
    }
    const key = `${to} ${isJudged} ${to <= from}`
    const trunk = trunks.get(key) ?? { to, isJudged, isBack: to <= from, from: new Set() }
    trunk.from.add(from)
    trunks.set(key, trunk)
  }

  const lines = [...straight.values()]
  const used = { left: 0, right: 0 }
  /** How many lines leave each box on each side, so that they don't leave from the same point. */
  const leaving = new Map<string, number>()
  for (const isBack of [false, true]) {
    const lanes: [number, number][][] = []
    const mine = [...trunks.values()].filter((trunk) => trunk.isBack === isBack).map((trunk) => {
      const all = [trunk.to, ...trunk.from]
      return { ...trunk, top: Math.min(...all), bottom: Math.max(...all) }
    })
    for (const { to, from, isJudged, top, bottom } of mine.sort((a, b) => a.bottom - a.top - (b.bottom - b.top))) {
      let lane = lanes.findIndex((taken) => taken.every(([first, last]) => bottom < first || top > last))
      if (lane === -1) lane = lanes.push([]) - 1
      lanes[lane]!.push([top, bottom])
      const x = isBack ? -(lane + 1) * LANE : column + (lane + 1) * LANE
      const target = rows[to]!
      const y = target.y + (target.isPill ? 10 : 14) + (isJudged ? 9 : 0)
      const edge = isBack ? target.x : target.x + target.width
      for (const at of from) {
        const source = rows[at]!
        const key = `${at} ${isBack}`
        const nth = leaving.get(key) ?? 0
        leaving.set(key, nth + 1)
        const leaves = source.y + source.height - (source.isPill ? 7 : 12) - nth * 7
        const side = isBack ? source.x : source.x + source.width
        lines.push({ from: source.path, to: target.path, isJudged, points: [[side, leaves], [x, leaves], [x, y], [edge, y]] })
      }
    }
    used[isBack ? 'left' : 'right'] = lanes.length > 0 ? (lanes.length + 1) * LANE : 0
  }
  return { lines, ...used }
}

const move = ({ boxes, lines, ...size }: Drawing, x: number, y: number): Drawing => ({
  ...size,
  boxes: boxes.map((box) => ({ ...box, x: box.x + x, y: box.y + y })),
  lines: lines.map((line) => moveLine(line, x, y)),
})

const moveLine = (line: Line, x: number, y: number): Line => ({ ...line, points: line.points.map(([a, b]): Point => [a + x, b + y]) })

const CORNER = 6

/** A line for `<path>`, with round corners. */
export function pathOf(points: Point[]): string {
  return points
    .map(([x, y], at) => {
      const [before, after] = [points[at - 1], points[at + 1]]
      if (!before) return `M${x},${y}`
      if (!after) return `L${x},${y}`
      const toward = ([a, b]: Point) => `${x + Math.sign(a - x) * CORNER},${y + Math.sign(b - y) * CORNER}`
      return `L${toward(before)} Q${x},${y} ${toward(after)}`
    })
    .join(' ')
}

/** The arrow at the end of a line, for `<path>`. */
export function arrowOf(points: Point[]): string {
  const [[a, b], [x, y]] = [points.at(-2)!, points.at(-1)!]
  const [dx, dy] = [Math.sign(x - a) * 7, Math.sign(y - b) * 7]
  return `M${x},${y} L${x - dx + dy / 2},${y - dy + dx / 2} L${x - dx - dy / 2},${y - dy - dx / 2} Z`
}
