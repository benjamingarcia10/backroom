import { useSyncExternalStore } from 'react'

export const THEME_CHOICES = ['system', 'light', 'dark'] as const
export type ThemeChoice = (typeof THEME_CHOICES)[number]

const STORAGE_KEY = 'backroom.theme'
const listeners = new Set<() => void>()

function isThemeChoice(value: unknown): value is ThemeChoice {
  return (THEME_CHOICES as readonly unknown[]).includes(value)
}

function stored(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return isThemeChoice(value) ? value : 'system'
  } catch {
    return 'system'
  }
}

/** Puts the choice on the root element. The tokens follow `color-scheme` from there. */
export function applyTheme(choice: ThemeChoice = stored()): void {
  const root = document.documentElement
  if (choice === 'system') delete root.dataset.theme
  else root.dataset.theme = choice

  // The browser chrome on a phone takes its colour from these tags, so a
  // manual choice has to override both of them.
  const canvas = getComputedStyle(root).backgroundColor
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.dataset.default ??= meta.content
    meta.content = choice === 'system' ? meta.dataset.default : canvas
  }
}

export function setTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, choice)
  } catch {
    // Private browsing can refuse storage. The choice still holds for this visit.
  }
  applyTheme(choice)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function current(): ThemeChoice {
  const value = document.documentElement.dataset.theme
  return isThemeChoice(value) ? value : 'system'
}

export function useTheme(): ThemeChoice {
  return useSyncExternalStore(subscribe, current)
}
