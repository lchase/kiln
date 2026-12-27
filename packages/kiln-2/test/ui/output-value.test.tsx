import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { OutputValue } from '@/components/output-value'

const html = (value: unknown) => renderToStaticMarkup(<OutputValue value={value} />)

it('shows a list of objects as a table while the columns have room', () => {
  expect(html([{ risk: 'Old data', plan: 'Drop it' }])).toContain('<table')
})

it('shows each object by itself when there are too many columns for a table', () => {
  const page = html([{ file: 'a.ts', line: 1, problem: 'Breaks', severity: 'P1', fix: 'Escape it' }])
  expect(page).not.toContain('<table')
  for (const text of ['File', 'a.ts', 'Severity', 'P1', 'Escape it']) expect(page).toContain(text)
})
