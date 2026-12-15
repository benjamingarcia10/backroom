import { useSyncExternalStore } from 'react'
import type { ActingPerson, StillActingResponse } from '../../shared/api.ts'
import { PIN_IDLE_SECONDS } from '../../shared/domain.ts'
import { api, ApiRequestError } from './api.ts'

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

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useActing(): ActingPerson | null {
  return useSyncExternalStore(subscribe, () => acting)
}

export const currentActing = () => acting

/** Calls `listener` with whoever is acting each time that changes, their PIN entry's new end included. */
export function watchActing(listener: (next: ActingPerson | null) => void) {
  return subscribe(() => listener(acting))
}

/** True on a shared device, where the device shell has registered the PIN prompt. */
export const onSharedDevice = () => asker !== null

/** How often typing tells the Worker the person is still at it: well inside PIN_IDLE_SECONDS, and not on every key. */
const STILL_ACTING_MS = 15_000
let toldAt = 0

/**
 * The acting person is typing, which saves nothing until they leave the field. Typing is still an action, so the
 * Worker, and then this page, give their PIN entry another PIN_IDLE_SECONDS.
 */
export function stillActing() {
  const person = acting?.personId
  if (!person || Date.now() - toldAt < STILL_ACTING_MS) return
  toldAt = Date.now()
  api<StillActingResponse>('/device/active', { method: 'POST', actingAs: person }).then(
    (answer) => {
      if (answer.acting?.personId === acting?.personId) setActing(answer.acting)
    },
    (error: unknown) => {
      toldAt = 0
      // The Worker no longer has this person acting, so the page must not either.
      if (error instanceof ApiRequestError && error.code === 'acting_changed' && acting?.personId === person) setActing(null)
    },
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
