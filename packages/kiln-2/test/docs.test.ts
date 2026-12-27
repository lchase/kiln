import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SCHEMA } from '../src/config.js'

const root = path.join(import.meta.dirname, '..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')

interface Schema {
  properties?: Record<string, Schema>
}

/** Every setting by its path, such as `sandbox.allow`. */
function settings({ properties = {} }: Schema, before = ''): string[] {
  return Object.entries(properties).flatMap(([name, schema]) => {
    const inside = settings(schema, `${before}${name}.`)
    return inside.length > 0 ? inside : [before + name]
  })
}

/** The part of a page's address that GitHub makes from a heading. */
const anchor = (heading: string) => heading.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-')
const withoutCode = (text: string) => text.replace(/```[\s\S]*?```/g, '')

/** These fail when something new isn't written down, or a link leads nowhere. */
describe('the docs', () => {
  it('name every setting of config.json', () => {
    const table = read('README.md')
    const missing = settings(SCHEMA as Schema).filter((name) => {
      // The four labels are explained where the issues are.
      const row = name.startsWith('sources.github.statusLabels.') ? `"${name.split('.').at(-1)}"` : `| \`${name}\` |`
      return !table.includes(row)
    })
    expect(missing).toEqual([])
  })

  it('name every key under x-kiln', () => {
    const { $defs } = JSON.parse(read('src/factory/x-kiln.schema.json')) as { $defs: Record<string, Schema> }
    const keys = Object.values($defs).flatMap(({ properties = {} }) => Object.keys(properties))
    const text = read('FACTORY.md')
    expect(keys.filter((key) => !new RegExp(`^\\| \`${key}\` +\\|`, 'm').test(text))).toEqual([])
  })

  it.each(['README.md', 'FACTORY.md'])('have no broken links in %s', (file) => {
    const broken = [...withoutCode(read(file)).matchAll(/\]\(([^)\s]+)\)/g)].flatMap(([, link = '']) => {
      if (/^https?:/.test(link)) return []
      const [target = '', heading] = link.split('#')
      const page = target === '' ? file : target
      if (!existsSync(path.join(root, page))) return [link]
      if (heading === undefined) return []
      const headings = [...withoutCode(read(page)).matchAll(/^#+ (.+)$/gm)].map(([, text = '']) => anchor(text))
      return headings.includes(heading) ? [] : [link]
    })
    expect(broken).toEqual([])
  })
})
