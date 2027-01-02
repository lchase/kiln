import { applyFavicon } from '@/lib/favicon'
import { DEFAULT_CHOICE, resolveTheme, STORAGE_KEY, SYSTEM } from '@/lib/theme-choice'

const lightQuery = () => window.matchMedia('(prefers-color-scheme: light)')

/** Null when the browser blocks storage. */
function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

/** The saved choice, or the default when it names a theme that is gone. */
export function savedChoice(themes: string[]): string {
  const saved = readStored()
  return saved !== null && [SYSTEM, ...themes].includes(saved) ? saved : DEFAULT_CHOICE
}

export function saveChoice(choice: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, choice)
  } catch {
    // The theme still applies, it just is not remembered.
  }
}

/** Applies a choice, and follows the system while that is the choice.
 * Returns a function that stops following. */
export function applyChoice(choice: string): () => void {
  const query = lightQuery()
  const root = document.documentElement
  const apply = () => {
    root.dataset.theme = resolveTheme(choice, query.matches)
    root.classList.toggle('dark', getComputedStyle(root).colorScheme === 'dark')
    applyFavicon(root)
  }
  apply()
  if (choice !== SYSTEM) return () => {}
  query.addEventListener('change', apply)
  return () => query.removeEventListener('change', apply)
}
