import { useSyncExternalStore, type ComponentProps, type MouseEvent } from 'react'

const CHANGED = 'kiln:navigate'

export function navigate(to: string): void {
  history.pushState(null, '', to)
  window.dispatchEvent(new Event(CHANGED))
  window.scrollTo(0, 0)
}

export function usePath(): string {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener('popstate', listener)
      window.addEventListener(CHANGED, listener)
      return () => {
        window.removeEventListener('popstate', listener)
        window.removeEventListener(CHANGED, listener)
      }
    },
    () => location.pathname,
  )
}

/** A link inside Kiln that doesn't reload the page. */
export function Link({ href, onClick, ...props }: ComponentProps<'a'> & { href: string }) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    const opensElsewhere = event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (event.defaultPrevented || opensElsewhere) return
    event.preventDefault()
    navigate(href)
  }
  return <a href={href} onClick={follow} {...props} />
}
