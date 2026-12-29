import { useSyncExternalStore, type ComponentProps, type MouseEvent } from 'react'

const CHANGED = 'kiln:navigate'

export function navigate(to: string): void {
  history.pushState(null, '', to)
  window.dispatchEvent(new Event(CHANGED))
  window.scrollTo(0, 0)
}

const follow = (listener: () => void) => {
  window.addEventListener('popstate', listener)
  window.addEventListener(CHANGED, listener)
  return () => {
    window.removeEventListener('popstate', listener)
    window.removeEventListener(CHANGED, listener)
  }
}

export const usePath = (): string => useSyncExternalStore(follow, () => location.pathname)

/** One value after the `?` of the address, and how to change it. The page stays where it is. */
export function useQuery(name: string): [string | undefined, (value: string | undefined) => void] {
  const search = useSyncExternalStore(follow, () => location.search, () => '')
  const set = (value: string | undefined) => {
    const query = new URLSearchParams(location.search)
    if (value === undefined) query.delete(name)
    else query.set(name, value)
    const text = query.toString()
    history.replaceState(null, '', location.pathname + (text && `?${text}`))
    window.dispatchEvent(new Event(CHANGED))
  }
  return [new URLSearchParams(search).get(name) ?? undefined, set]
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
