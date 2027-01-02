/** The path of Lucide's `Flame`, the icon in the sidebar. A test keeps the two the same. */
export const FLAME_PATH = 'M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4'

/** The tab icon: the sidebar's flame in one color. */
export const faviconHref = (color: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="${FLAME_PATH}"/></svg>`,
  )}`

/** Draws the tab icon in the theme's `--primary`, as the sidebar's flame is. Call it after the theme changed. */
export function applyFavicon(root: HTMLElement = document.documentElement): void {
  const color = getComputedStyle(root).getPropertyValue('--primary').trim()
  if (!color) return
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    document.head.append(link)
  }
  link.type = 'image/svg+xml'
  link.href = faviconHref(color)
}
