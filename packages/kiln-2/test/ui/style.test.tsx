// The rules of STYLE.md that a test can check.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AppSidebar } from '@/components/app-sidebar'
import { Markdown } from '@/components/markdown'
import { Badge } from '@/components/ui/badge'
import { SidebarProvider } from '@/components/ui/sidebar'
import { ACTORS, stateTone, THREAD_STATES } from '@/lib/task-view'
import { WaitingLine } from '@/pages/inbox'
import { Counts } from '@/pages/tasks'
import type { TaskSummary } from '../../src/task.js'

const UI = path.join(import.meta.dirname, '..', '..', 'ui')

const sidebar = (waiting: number, open = true) =>
  renderToStaticMarkup(
    <SidebarProvider defaultOpen={open}>
      <AppSidebar path="/" waiting={waiting} troubled={0} />
    </SidebarProvider>,
  )

it('holds no hex color outside the themes', () => {
  const files = readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((file) => /\.(tsx?|css|html)$/.test(file) && !file.startsWith('themes'))
  const found = files.filter((file) => /#[0-9a-f]{3,8}\b/i.test(readFileSync(path.join(UI, file), 'utf8').replace(/&#\d+;/g, '')))
  expect(found).toEqual([])
})

describe('waiting on you', () => {
  it('has the human color', () => {
    expect(stateTone('waiting')).toBe('human')
    expect(ACTORS.you.tone).toBe('human')
    expect(THREAD_STATES.open.tone).toBe('human')
  })

  it('is counted in the human color in the sidebar', () => {
    const page = sidebar(3)
    expect(page).toMatch(/<span[^>]*text-human[^>]*>3 <span class="sr-only">waiting<\/span>/)
    expect(page).not.toContain('text-changes')
  })

  it('is still counted when the sidebar is folded', () => {
    const badge = /<div[^>]*data-slot="sidebar-menu-badge"[^>]*>/.exec(sidebar(3, false))?.[0]
    expect(badge).toContain('group-data-[collapsible=icon]:flex')
    expect(badge).not.toContain('group-data-[collapsible=icon]:hidden')
  })
})

it('gives a normal outcome no color', () => {
  expect(stateTone('done')).toBe('outline')
})

it('draws a status badge as a rectangle, and a count as a pill', () => {
  expect(renderToStaticMarkup(<Badge variant="live">Running</Badge>)).toContain('rounded-md')
  expect(renderToStaticMarkup(<Badge variant="live">Running</Badge>)).not.toContain('rounded-full')
  expect(sidebar(3)).toContain('rounded-full')
})

it('puts a small flame beside the product name', () => {
  expect(sidebar(0)).toMatch(/<svg[^>]*lucide-flame[^>]*aria-hidden="true"[^>]*>.*Kiln 2\.0/)
})

it('shows what an agent wrote as reading text', () => {
  expect(renderToStaticMarkup(<Markdown text="A plan" />)).toContain('text-[15px] leading-6 max-w-[70ch]')
})

describe('the count of tasks waiting on you', () => {
  const task = (state: TaskSummary['state']) => ({ state, usage: { tokens: 0 } }) as TaskSummary

  it('is in the human color on Tasks, in the line under the title', () => {
    const page = renderToStaticMarkup(<Counts tasks={[task('waiting'), task('running')]} />)
    expect(page).toMatch(/text-human[^>]*>1 needs you</)
    expect(page.match(/text-human/g)).toHaveLength(1)
    expect(renderToStaticMarkup(<Counts tasks={[task('running')]} />)).not.toContain('text-human')
  })

  it('is the main answer of the Inbox, at the size of a control', () => {
    const line = renderToStaticMarkup(<WaitingLine count={3} />)
    expect(line).toMatch(/<span class="[^"]*text-sm[^"]*text-human[^"]*">3 tasks need you<\/span>/)
    expect(renderToStaticMarkup(<WaitingLine count={1} />)).toContain('1 task needs you')
    expect(renderToStaticMarkup(<WaitingLine count={1} plans={2} />)).toContain('1 task and 2 plans need you')
    expect(renderToStaticMarkup(<WaitingLine count={0} plans={1} />)).toContain('1 plan needs you')
    expect(renderToStaticMarkup(<WaitingLine count={0} suggestions={2} />)).toContain('2 suggestions need you')
    expect(renderToStaticMarkup(<WaitingLine count={0} />)).toBe('Nothing needs you')
  })
})
