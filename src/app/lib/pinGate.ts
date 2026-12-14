import { useSyncExternalStore } from 'react'
import type { ActingPerson } from '../../shared/api.ts'
import { PIN_IDLE_SECONDS } from '../../shared/domain.ts'

/**
 * On a shared device, who has entered their PIN, and the one PIN prompt that
 * every refused action waits on. The Worker decides; this only mirrors its
 * answer so the device can say whose name an action goes under.
 */

type Asker = () => Promise<ActingPerson | null>

let asker: Asker | null = null
let asking: Promise<ActingPerson | null> | null = null
let acting: ActingPerson | null = null
let expiry: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

/** Records who is acting until the time the Worker gave, and forgets them then. */
export function setActing(next: ActingPerson | null) {
  acting = next
  if (expiry) clearTimeout(expiry)
  expiry = next ? setTimeout(() => setActing(null), Math.max(0, new Date(next.until).getTime() - Date.now())) : null
  emit()
}

/** The Worker gives the acting person another PIN_IDLE_SECONDS with every action, so the device does too. */
export function noteAction() {
  if (acting) setActing({ ...acting, until: new Date(Date.now() + PIN_IDLE_SECONDS * 1000).toISOString() })
}

export function useActing(): ActingPerson | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => acting,
  )
}

/** The device shell registers the prompt. Elsewhere there is none, and a refusal stays a refusal. */
export function setPinAsker(next: Asker | null) {
  asker = next
}

/**
 * Asks for a PIN once, however many actions are waiting for it. Resolves to
 * the person who entered it, or null when the prompt was closed.
 */
export function askForPin(): Promise<ActingPerson | null> {
  if (!asker) return Promise.resolve(null)
  asking ??= asker().finally(() => {
    asking = null
  })
  return asking
}
