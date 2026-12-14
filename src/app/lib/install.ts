import { useSyncExternalStore } from 'react'

/** Chromium's install prompt event, which is not in the DOM types. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export type InstallWay =
  /** Already opened from the home screen. */
  | 'installed'
  /** The browser offers its own install prompt, which a button can open. */
  | 'prompt'
  /** Safari on iPhone and iPad, where only the Share menu adds to the home screen. */
  | 'share_menu'
  /** Nothing this page can offer. The browser's own menu may still install it. */
  | 'menu'

let deferred: InstallPromptEvent | null = null
const listeners = new Set<() => void>()
const emit = () => {
  for (const listener of listeners) listener()
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Keep the browser's mini bar away; the account sheet offers install instead.
    event.preventDefault()
    deferred = event as InstallPromptEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    emit()
  })
}

function current(): InstallWay {
  if (window.matchMedia('(display-mode: standalone)').matches) return 'installed'
  if (deferred) return 'prompt'
  // Only Safari on iOS has navigator.standalone, and it is false in a browser tab.
  if ((navigator as Navigator & { standalone?: boolean }).standalone === false) return 'share_menu'
  return 'menu'
}

export function useInstallWay(): InstallWay {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, current)
}

export async function promptInstall(): Promise<void> {
  const event = deferred
  if (!event) return
  deferred = null
  emit()
  await event.prompt()
}
