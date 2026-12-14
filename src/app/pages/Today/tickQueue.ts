import { useSyncExternalStore } from 'react'
import { ApiRequestError } from '../../lib/api.ts'

/**
 * Ticks waiting for the server, for the open page only. A tick shows at once
 * from here, before any answer. A save that fails for lack of a connection
 * stays here marked failed and is sent again when the browser comes back
 * online, and every few seconds meanwhile. Saving a tick twice is harmless,
 * because the Worker treats "done" as a state to reach and not a toggle.
 *
 * There is no service worker and no offline storage: closing the page drops
 * whatever is still waiting.
 */

export interface PendingTick {
  /** What the person asked for last. */
  done: boolean
  status: 'saving' | 'failed'
}

interface Job {
  /** Saves the state and puts the answer in the page's data before it resolves. */
  send: (done: boolean) => Promise<void>
  /** The Worker said no, such as when the person is not on shift. The tick is dropped. */
  onRefused: (error: ApiRequestError) => void
}

const RETRY_MS = 8000

const pending = new Map<string, PendingTick>()
const jobs = new Map<string, Job>()
const sending = new Set<string>()
const listeners = new Set<() => void>()
/** A fresh copy on every change, so React can tell that something changed. */
let snapshot: ReadonlyMap<string, PendingTick> = new Map()
let retryTimer: ReturnType<typeof setInterval> | null = null

function emit() {
  snapshot = new Map(pending)
  for (const listener of listeners) listener()
}

function set(key: string, value: PendingTick | null) {
  if (value) pending.set(key, value)
  else pending.delete(key)
  emit()
}

/** A refusal is final. Anything else, a dropped connection or a server hiccup, is worth another try. */
function isRefusal(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && error.status < 500 && error.code !== 'unknown'
}

async function drain(key: string) {
  sending.add(key)
  try {
    for (;;) {
      const wanted = pending.get(key)
      const job = jobs.get(key)
      if (!wanted || !job) return
      try {
        await job.send(wanted.done)
      } catch (error) {
        if (isRefusal(error)) {
          set(key, null)
          job.onRefused(error)
        } else {
          set(key, { done: pending.get(key)?.done ?? wanted.done, status: 'failed' })
          scheduleRetry()
        }
        return
      }
      // Another tap while this one was on its way: send the newer wish.
      if (pending.get(key)?.done === wanted.done) {
        set(key, null)
        return
      }
    }
  } finally {
    sending.delete(key)
  }
}

function retryFailed() {
  let waiting = false
  for (const [key, tick] of pending) {
    if (tick.status !== 'failed') continue
    waiting = true
    if (sending.has(key)) continue
    set(key, { ...tick, status: 'saving' })
    void drain(key)
  }
  if (!waiting && retryTimer) {
    clearInterval(retryTimer)
    retryTimer = null
  }
}

function scheduleRetry() {
  retryTimer ??= setInterval(retryFailed, RETRY_MS)
}

if (typeof window !== 'undefined') window.addEventListener('online', retryFailed)

/** Records the person's wish and starts saving it. The tick shows from this moment. */
export function saveTick(key: string, done: boolean, job: Job) {
  jobs.set(key, job)
  const before = pending.get(key)
  set(key, { done, status: before?.status === 'failed' ? 'failed' : 'saving' })
  if (!sending.has(key)) void drain(key)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The waiting tick for one item or task, if any. */
export function usePendingTick(key: string): PendingTick | undefined {
  return useSyncExternalStore(subscribe, () => snapshot.get(key))
}

/** Every waiting tick, for a count that moves with the taps. */
export function usePendingTicks(): ReadonlyMap<string, PendingTick> {
  return useSyncExternalStore(subscribe, () => snapshot)
}

/** Whether a row shows as done: the waiting tick if there is one, else the saved state. */
export function shownDone(saved: unknown, waiting: PendingTick | undefined): boolean {
  return waiting ? waiting.done : Boolean(saved)
}

export const itemKey = (id: string) => `item:${id}`
export const taskKey = (id: string) => `task:${id}`
