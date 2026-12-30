import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Workflow } from '@/pages/workflow'
import { arrowOf, drawWay, pathOf, placeOf, wayLabel, type Box, type Drawing } from '@/lib/workflow-view'
import type { TaskState, TaskSummary } from '../../src/task.js'
import { drawWorkflow } from '../../src/workflow.js'
import { copyExample } from '../factory/helpers.js'

/** Stands in for the skills from other repositories. */
function find() {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln2-skills-'))
  for (const base of ['skills', 'packages/kiln/skills']) {
    for (const name of ['implement', 'tdd', 'codebase-design', 'smart-review', 'show-evidence', 'frontend-design']) {
      mkdirSync(path.join(dir, base, name), { recursive: true })
      writeFileSync(path.join(dir, base, name, 'SKILL.md'), `---\nname: ${name}\ndescription: A skill.\n---\nDo it.`)
    }
  }
  return { dir }
}

const example = drawWorkflow(copyExample('ticket-to-pr').load(find))
const delivery = drawWorkflow(copyExample('delivery').load())
const start = example.ways[0]!

const task = (state: TaskState, visit?: string, automation?: string) => ({ id: 7, title: 'Fix export', state, visit, automation }) as TaskSummary
const boxOf = ({ boxes }: Drawing, path: string) => boxes.find((box) => box.path === path)!
const linesOf = ({ lines }: Drawing) => lines.map(({ from, to, isJudged }) => `${from} > ${to}${isJudged ? ' (judged)' : ''}`)

describe('what a factory can do', () => {
  it('has one way for each place where tasks begin, with only the stages they can get to', () => {
    const names = Object.fromEntries(example.ways.map((way) => [wayLabel(way), way.group.stages.map(({ name }) => name)]))
    expect(names).toMatchObject({
      'New tasks': ['check_ticket', 'reproduce', 'investigate', 'delivery', 'finish'],
      Vulnerabilities: ['vulnerability', 'second_look', 'fix_vulnerability', 'announce'],
      Reviews: ['review_request'],
      'A round on a pull request': ['fix', 'review'],
    })
  })

  it('says who decides on each route, and what Kiln checks', () => {
    const group = start.group.stages.find(({ name }) => name === 'delivery')!.group!
    expect(group.start.map(({ to, how }) => [to, how])).toEqual([['build_backend', 'rule'], ['build_frontend', 'foreman'], ['build_backend', 'otherwise']])
    const review = group.stages.find(({ name }) => name === 'review')!
    expect(review).toMatchObject({ worker: { name: 'reviewer', model: 'sonnet' }, lead: 'smart-review', produces: [{ name: 'review', fields: expect.arrayContaining(['verdict', 'findings']) }] })
    expect(review.checks).toEqual(['The files in review.findings.file exist, and have the line that is named.', "If it changed files, the repository's checks pass."])
  })
})

describe('the drawing', () => {
  it('has every route once, and one end for each way to end', () => {
    const drawing = drawWay(start)
    expect(linesOf(drawing)).toEqual(expect.arrayContaining(['delivery/:start > delivery/build_frontend (judged)', 'delivery/:start > delivery/build_backend', 'delivery/review > delivery/build_frontend', 'investigate > :endQuestion answered', 'finish > :end', 'finish > delivery']))
    expect(new Set(linesOf(drawing)).size).toBe(drawing.lines.length)
    expect(drawing.boxes.filter(({ kind, path }) => kind === 'end' && !path.includes('/')).map(({ label }) => label)).toEqual(['Pull request', 'Question answered'])
  })

  it.each([...example.ways, ...delivery.ways].map((way) => [wayLabel(way), way] as const))('has no line behind a box, and none outside it: %s', (_, way) => {
    const drawing = drawWay(way)
    // A line of a group runs inside its box.
    const isAround = (box: Box, from: string) => box.kind === 'group' && from.startsWith(`${box.path}/`)
    for (const { from, points } of drawing.lines) {
      for (const [x, y] of points) expect(x >= 0 && x <= drawing.width && y >= 0 && y <= drawing.height).toBe(true)
      points.slice(1).forEach(([x2, y2], at) => {
        const [x1, y1] = points[at]!
        const crossed = drawing.boxes.filter((box) => !isAround(box, from) && Math.max(x1, x2) > box.x && Math.min(x1, x2) < box.x + box.width && Math.max(y1, y2) > box.y && Math.min(y1, y2) < box.y + box.height)
        expect(crossed.map(({ path }) => path)).toEqual([])
      })
    }
  })

  it('goes down on the right and back up on the left', () => {
    const drawing = drawWay(start)
    const x = (from: string, to: string) => drawing.lines.find((line) => line.from === from && line.to === to)!.points[1]![0]
    expect(x('finish', 'delivery')).toBeLessThan(boxOf(drawing, 'delivery').x)
    expect(x('check_ticket', 'delivery')).toBeGreaterThan(boxOf(drawing, 'delivery').x + boxOf(drawing, 'delivery').width)
  })

  it('draws no lines between stages that run at the same time', () => {
    expect(linesOf(drawWay(delivery.ways[0]!)).filter((line) => line.startsWith('delivery/reviews/'))).toEqual([])
  })

  it('has round corners and an arrow that points along the line', () => {
    expect(pathOf([[0, 0], [20, 0], [20, 40]])).toBe('M0,0 L14,0 Q20,0 20,6 L20,40')
    expect(arrowOf([[0, 0], [0, 20]])).toBe('M0,20 L3.5,13 L-3.5,13 Z')
  })
})

describe('where a task is', () => {
  it.each([
    [task('queued'), 'start', ':start'],
    [task('running', 'delivery#2/build_backend#3'), 'start', 'delivery/build_backend'],
    [task('running', 'delivery#1/foreman#1'), 'start', 'delivery'],
    [task('waiting', 'finish#1'), 'start', 'finish'],
    [task('in_review', 'finish#1'), 'start', ':end'],
    [task('in_review', 'round#1/fix#1'), 'start', ':end'],
    [task('running', 'round#1/fix#1'), 'round', 'fix'],
    [task('running', 'vulnerability#1', 'vulnerabilities'), 'vulnerability', 'vulnerability'],
    [task('running', 'old_stage#1'), 'start', undefined],
  ])('finds it: %o', (summary, way, path) => {
    expect(placeOf(summary, example.ways)).toEqual({ way, path })
  })

  it('leaves out what is over', () => {
    expect(placeOf(task('done', 'finish#1'), example.ways)).toBeUndefined()
  })
})

describe('the page', () => {
  const page = (tasks: TaskSummary[], problems: string[] = []) => renderToStaticMarkup(<Workflow details={{ ...example, problems }} tasks={tasks} />)

  it('shows the first stage beside the drawing, and tasks where they are', () => {
    const html = page([task('waiting', 'check_ticket#1')])
    expect(html).toContain('Where it goes next')
    expect(html).toMatch(/text-human[^>]*>Task #7</)
    expect(html).toContain('A dashed line is one that the foreman decides about.')
  })

  it('names a task at a stage that is gone, and mistakes in the files', () => {
    const html = page([task('running', 'old_stage#1')], ['factory.yaml: is broken'])
    expect(html).toContain("1 task runs on an older version, at a stage that isn&#x27;t here")
    expect(html).toContain('factory.yaml: is broken')
  })
})
