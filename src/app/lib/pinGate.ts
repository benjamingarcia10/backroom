import { useSyncExternalStore } from 'react'
import type { ActingPerson, StillActingResponse } from '../../shared/api.ts'
import { PIN_IDLE_SECONDS } from '../../shared/domain.ts'
import { api, ApiRequestError } from './api.ts'

/**
 * On a shared device, who has entered their PIN, and the one PIN prompt. The
 * Worker decides; this only mirrors its answer so the device can say whose
 * name an action goes under, and drop what a person left unsaved when their
 * turn ends.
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

/**
 * Every place that keeps a person's changes until the Worker accepts them. When that person's turn ends, each
 * drops the person's changes, so none is sent later under the next person, and says how many it dropped.
 */
const turnStores = new Set<(personId: string) => number>()

export function keepsChangesFor(drop: (personId: string) => number) {
  turnStores.add(drop)
  return () => {
    turnStores.delete(drop)
  }
}

/** Drops whatever the person has not had accepted yet, such as when they choose to finish without it. */
export function dropChangesOf(personId: string): number {
  let dropped = 0
  for (const drop of turnStores) dropped += drop(personId)
  return dropped
}

/** How a turn ended, for the person whose turn it was: what was not saved, and whether it reached TURN_MAX_MINUTES. */
export interface TurnEnded {
  name: string
  changes: number
  capped: boolean
}

let ended: TurnEnded | null = null
const endedListeners = new Set<() => void>()

function setEnded(next: TurnEnded | null) {
  ended = next
  for (const listener of endedListeners) listener()
}

/** Records who is acting until the time the Worker gave, and forgets them then. */
export function setActing(next: ActingPerson | null) {
  const before = acting
  acting = next
  if (expiry) clearTimeout(expiry)
  expiry = next ? setTimeout(() => setActing(null), Math.max(0, new Date(next.until).getTime() - Date.now())) : null
  if (before && before.personId !== next?.personId) {
    const changes = dropChangesOf(before.personId)
    const capped = before.until >= before.turnEnds && Date.now() >= new Date(before.turnEnds).getTime()
    if (changes > 0 || capped) setEnded({ name: before.displayName, changes, capped })
  }
  emit()
}

/** The Worker gives the acting person another PIN_IDLE_SECONDS with each of their actions, up to the end of the turn, so the device does too. */
export function noteAction(personId: string) {
  if (acting?.personId !== personId) return
  const idle = new Date(Date.now() + PIN_IDLE_SECONDS * 1000).toISOString()
  setActing({ ...acting, until: idle < acting.turnEnds ? idle : acting.turnEnds })
}

export const lastTurnEnded = () => ended

export function useTurnEnded(): { ended: TurnEnded | null; dismiss: () => void } {
  const current = useSyncExternalStore(
    (listener) => {
      endedListeners.add(listener)
      return () => {
        endedListeners.delete(listener)
      }
    },
    () => ended,
  )
  return { ended: current, dismiss: () => setEnded(null) }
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

/** The device shell registers the prompt. Elsewhere there is none. */
export function setPinAsker(next: Asker | null) {
  asker = next
}

/**
 * Opens the PIN prompt. Call it only from something a person just did: nothing
 * running on its own may ask, or the next person's PIN would carry it. Resolves
 * to the person who entered it, or null when the prompt was closed.
 */
export function askForPin(): Promise<ActingPerson | null> {
  if (!asker) return Promise.resolve(null)
  asking ??= asker().finally(() => {
    asking = null
  })
  return asking
}

/** Who a change belongs to: on a shared device the person acting when it was made, on a person's own session nobody but them. */
export type Owner = { actingAs: string | null }

/**
 * For a change a person makes now, such as a tick, the person it belongs to. On a shared device that is whoever is
 * acting, after asking for a PIN if nobody is. The answer is taken once, here, and travels with the change: a change
 * sent again later still names this person, and the Worker refuses it if someone else is acting by then. Resolves to
 * null when the prompt was closed.
 */
export async function claimChange(): Promise<Owner | null> {
  if (!onSharedDevice()) return { actingAs: null }
  const person = acting ?? (await askForPin())
  return person ? { actingAs: person.personId } : null
}
