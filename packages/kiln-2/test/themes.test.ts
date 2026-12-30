import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveTheme, STORAGE_KEY } from '../ui/lib/theme-choice.js'

const UI = path.join(import.meta.dirname, '..', 'ui')
const read = (file: string) => readFileSync(path.join(UI, file), 'utf8')

function values(theme: string): Record<string, string> {
  return Object.fromEntries([...read(`themes/${theme}.css`).matchAll(/^\s*(?:--)?([\w-]+):\s*(.+);$/gm)].map((m) => [m[1], m[2]]))
}

/** WCAG contrast ratio of two #rrggbb colors. */
function contrast(a = '', b = ''): number {
  const [low, high] = [a, b]
    .map((hex) => {
      const [r, g, bl] = [1, 3, 5].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      }) as [number, number, number]
      return 0.2126 * r + 0.7152 * g + 0.0722 * bl
    })
    .sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

const THEMES = readdirSync(path.join(UI, 'themes')).map((file) => file.replace('.css', ''))
const PAIRS = [
  ['foreground', 'background'],
  ...['card', 'popover', 'primary', 'secondary', 'muted', 'accent'].map((name) => [`${name}-foreground`, name]),
  ...['muted-foreground', 'destructive', 'live', 'pass', 'changes', 'human'].flatMap((name) => [
    [name, 'background'],
    [name, 'card'],
    [name, 'muted'],
  ]),
] as [string, string][]

describe.each(THEMES)('theme %s', (theme) => {
  it('sets every value the dark theme sets', () => {
    expect(Object.keys(values(theme)).sort()).toEqual(Object.keys(values('dark')).sort())
  })

  it('is named after its file and says whether it is light or dark', () => {
    expect(read(`themes/${theme}.css`)).toContain(`[data-theme='${theme}']`)
    expect(values(theme)['color-scheme']).toMatch(/^(light|dark)$/)
  })

  it.each(PAIRS)('has readable %s on %s', (text, behind) => {
    const v = values(theme)
    expect(contrast(v[text], v[behind])).toBeGreaterThanOrEqual(4.5)
  })
})

/** `share` of one color on another, as CSS's color-mix makes it. */
function mix(color = '', behind = '', share: number): string {
  const part = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16)
  return `#${[1, 3, 5].map((i) => Math.round(part(color, i) * share + part(behind, i) * (1 - share)).toString(16).padStart(2, '0')).join('')}`
}

// On the board, a card's status sits on a little of its own color.
describe.each(THEMES)('the tints of theme %s', (theme) => {
  it.each(['human', 'live', 'pass', 'changes', 'destructive'])('leave text on %s readable', (tone) => {
    const v = values(theme)
    const tint = mix(v[tone], v.background, Number.parseFloat(v.tint ?? '') / 100)
    expect(contrast(v[tone], tint)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(v.foreground, tint)).toBeGreaterThanOrEqual(4.5)
  })
})

// A selected or hovered control is told apart by its accent background alone.
it.each(THEMES)('theme %s has an accent that stands out from the background', (theme) => {
  const v = values(theme)
  expect(contrast(v.accent, v.background)).toBeGreaterThanOrEqual(1.2)
})

describe('choosing a theme', () => {
  it('follows the system only when asked to', () => {
    expect(resolveTheme('system', true)).toBe('light')
    expect(resolveTheme('system', false)).toBe('dark')
    expect(resolveTheme('gruvbox', true)).toBe('gruvbox')
  })

  it('uses the same storage key before and after the page loads', () => {
    expect(read('index.html')).toContain(`localStorage.getItem('${STORAGE_KEY}')`)
  })
})

it('makes the main action ember in the dark theme, the orange of waiting on you', () => {
  expect(values('dark').primary).toBe(values('dark').human)
})
