import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Markdown } from '@/components/markdown'

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />)

it('formats headings, lists, code and tables', () => {
  const page = html('# Plan\n\n1. Edit `a.ts`\n2. **Test** it\n\n```ts\nconst a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |')
  for (const tag of ['<h4', '<ol', '<code', '<strong>', '<pre', '<table']) expect(page).toContain(tag)
  expect(page).not.toContain('# Plan')
})

it('shows HTML as text, so a ticket or an agent can put none into the page', () => {
  const page = html('Hi <img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n<iframe src="https://evil.example"></iframe>')
  expect(page).not.toMatch(/<(?:img|script|iframe)/)
  expect(page).toContain('&lt;script&gt;')
})

it('links only to websites, and says which', () => {
  expect(html('[your bank](https://evil.example/login)')).toMatch(/href="https:\/\/evil\.example\/login"[^>]*>your bank<\/a>.*\(evil\.example\)/)
  expect(html('https://github.com/me/app')).not.toContain('(github.com)')
  expect(html('[https://github.com/evil.example](https://evil.example)')).toContain('(evil.example)')
  for (const address of ['javascript:alert(1)', 'data:text/html,x', '/tasks/1', 'docs/a.md']) {
    expect(html(`[go](${address})`)).not.toContain('href')
  }
})

it('loads no picture from elsewhere', () => {
  const page = html('![Result](https://evil.example/seen.png)')
  expect(page).not.toContain('<img')
  expect(page).toContain('(evil.example)')
})
