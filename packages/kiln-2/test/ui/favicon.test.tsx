import { FlameIcon } from 'lucide-react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { FLAME_PATH, faviconHref } from '@/lib/favicon'

const svgOf = (href: string) => decodeURIComponent(href.replace('data:image/svg+xml,', ''))

it("draws the flame of the sidebar, so the tab and the app look the same", () => {
  expect(renderToStaticMarkup(<FlameIcon />)).toContain(`d="${FLAME_PATH}"`)
})

it('draws it in the color it is given', () => {
  const svg = svgOf(faviconHref('#ff7a45'))
  expect(svg).toContain('stroke="#ff7a45"')
  expect(svg).toContain(`<path d="${FLAME_PATH}"/>`)
  expect(svgOf(faviconHref('#6f4cde'))).toContain('stroke="#6f4cde"')
})
