export const SYSTEM = 'system'

/** The page's saved choice: a theme's name, or `system`. The script in
 * index.html reads the same key and applies the same rule, before the
 * first paint. */
export const STORAGE_KEY = 'kiln2.theme'
export const DEFAULT_CHOICE = 'dark'

export function resolveTheme(choice: string, prefersLight: boolean): string {
  if (choice !== SYSTEM) return choice
  return prefersLight ? 'light' : 'dark'
}
