import { useSyncExternalStore } from 'react'
import { ApiRequestError } from '../../lib/api.ts'
import { keepsChangesFor, type Owner } from '../../lib/pinGate.ts'

/**
 * Ticks waiting for the server, for the open page only. A tick shows at once
 * from here, before any answer. A save that fails for lack of a connection
 * stays here marked failed and is sent again when the browser comes back
 * online, and every few seconds meanwhile. Saving a tick twice is harmless,
 * because the Worker treats "done" as a state to reach and not a toggle.
 *
 * Each tick carries the person who made it. On a shared device it is sent,
 * the first time and every time after, under that person, and when their turn
 * ends it is dropped, so it never lands under the next person's name.
 *
 * There is no service worker and no offline storage: closing the page drops
 * whatever is still waiting.
 */

export interface PendingTick extends Owner {
  /** What the person asked for last. */
  done: boolean
  status: 'saving' | 'failed'
}

export interface TickJob {
  /** Saves the state under its owner and puts the answer in the page's data before it resolves. */
  send: (done: boolean, owner: Owner) => Promise<void>
  /**
   * The Worker said no, such as when the person is not on shift. The tick is dropped. `retried` is false when the
   * answer came to the send the tap itself started, so the person who tapped is still there to be asked something.
   */
  onRefused: (error: ApiRequestError, retried: boolean) => void
}

export const RETRY_MS = 8000

/** A refusal is final. Anything else, a dropped connection or a server hiccup, is worth another try. */
function isRefusal(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && error.status < 500 && error.code !== 'unknown'
}

export type TickQueue = ReturnType<typeof createTickQueue>

export function createTickQueue() {
  const pending = new Map<string, PendingTick>()
  const jobs = new Map<string, TickJob>()
  const sending = new Set<string>()
  const listeners = new Set<() => void>()
  /** A fresh copy on every change, so React can tell that something changed. */
  let snapshot: ReadonlyMap<string, PendingTick> = new Map()
  let retryTimer: ReturnType<typeof setInterval> | null = null
  // Bumped when a person's ticks are dropped, so the answer to one already out changes nothing.
  let generation = 0

  function emit() {
    snapshot = new Map(pending)
    for (const listener of listeners) listener()
  }

  function set(key: string, value: PendingTick | null) {
    if (value) pending.set(key, value)
    else pending.delete(key)
    emit()
  }

  async function drain(key: string, retried: boolean) {
    sending.add(key)
    try {
      for (;;) {
        const wanted = pending.get(key)
        const job = jobs.get(key)
        if (!wanted || !job) return
        const sent = generation
        try {
          await job.send(wanted.done, { actingAs: wanted.actingAs })
        } catch (error) {
          if (sent !== generation) continue
          if (isRefusal(error)) {
            set(key, null)
            job.onRefused(error, retried)
          } else {
            set(key, { ...(pending.get(key) ?? wanted), status: 'failed' })
            scheduleRetry()
          }
          return
        }
        if (sent !== generation) continue
        // Another tap while this one was on its way: send the newer wish.
        const latest = pending.get(key)
        if (latest?.done === wanted.done && latest.actingAs === wanted.actingAs) {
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
      void drain(key, true)
    }
    if (!waiting && retryTimer) {
      clearInterval(retryTimer)
      retryTimer = null
    }
  }

  function scheduleRetry() {
    retryTimer ??= setInterval(retryFailed, RETRY_MS)
  }

  return {
    /** Records the person's wish, under the person who made it, and starts saving it. The tick shows from this moment. */
    save(key: string, done: boolean, owner: Owner, job: TickJob) {
      jobs.set(key, job)
      const before = pending.get(key)
      const status = before?.status === 'failed' && before.actingAs === owner.actingAs ? 'failed' : 'saving'
      set(key, { done, actingAs: owner.actingAs, status })
      if (!sending.has(key)) void drain(key, false)
    },
    retryFailed,
    /** Forgets one person's ticks: none is sent again, and the rows show what the Worker holds. Returns how many. */
    dropOf(personId: string): number {
      const theirs = [...pending].filter(([, tick]) => tick.actingAs === personId).map(([key]) => key)
      if (theirs.length === 0) return 0
      generation += 1
      for (const key of theirs) pending.delete(key)
      emit()
      return theirs.length
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => snapshot,
  }
}

const queue = createTickQueue()
keepsChangesFor(queue.dropOf)
if (typeof window !== 'undefined') window.addEventListener('online', queue.retryFailed)

export const saveTick = queue.save

/** The waiting tick for one item or task, if any. */
export function usePendingTick(key: string): PendingTick | undefined {
  return useSyncExternalStore(queue.subscribe, () => queue.snapshot().get(key))
}

/** Every waiting tick, for a count that moves with the taps. */
export function usePendingTicks(): ReadonlyMap<string, PendingTick> {
  return useSyncExternalStore(queue.subscribe, queue.snapshot)
}

/** Whether a row shows as done: the waiting tick if there is one, else the saved state. */
export function shownDone(saved: unknown, waiting: PendingTick | undefined): boolean {
  return waiting ? waiting.done : Boolean(saved)
}

export const itemKey = (id: string) => `item:${id}`
export const taskKey = (id: string) => `task:${id}`
