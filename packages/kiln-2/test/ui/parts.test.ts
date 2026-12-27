import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const UI = path.join(import.meta.dirname, '..', '..', 'ui')
const files = readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.tsx') && !file.startsWith(path.join('components', 'ui')))

it('finds the files of the page', () => expect(files).toContain('app.tsx'))

// These look different in each browser and ignore the theme. The parts in components/ui/ replace them.
it.each(files)('%s uses no select, checkbox, fold-out or dialog of the browser', (file) => {
  expect(readFileSync(path.join(UI, file), 'utf8')).not.toMatch(/<(?:select|details|dialog)\b|type="(?:checkbox|radio)"|\b(?:confirm|alert|prompt)\(/)
})
