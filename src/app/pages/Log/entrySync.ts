import type { LogEntryView } from '../../../shared/api.ts'
import type { LogValue } from '../../../shared/log.ts'

/** One person's entry for one field, at one place, on one day. */
export interface LogSlot {
  personId: string
  fieldId: string
  locationId: string
  date: string
}

/** One change the person asked for. Times change one moment at a time, so no change carries a list read earlier. */
export type LogOp = { kind: 'set'; value: LogValue | null } | { kind: 'add'; at: string } | { kind: 'remove'; at: string }

/** The Worker's reason for refusing one value or moment. */
export interface Refusal {
  message: string
  value: unknown
}

export interface SlotState {
  /** What the Worker has not accepted yet, in the order the person asked. The first is the one out, if any. */
  readonly ops: readonly LogOp[]
  readonly sending: boolean
  /** Why nothing is being sent: no connection, or the last request failed. */
  readonly stalled: 'offline' | 'failed' | null
  readonly refusal: Refusal | null
}

export type Phase = 'waiting' | 'failed' | 'saving' | null

const IDLE: SlotState = { ops: [], sending: false, stalled: null, refusal: null }

export interface EntrySyncDeps {
  send: (slot: LogSlot, op: LogOp) => Promise<LogEntryView | null>
  /** Puts the Worker's answer where the page reads what the Worker holds. */
  accepted: (slot: LogSlot, entry: LogEntryView | null) => Promise<void>
  /** The reason to show when the Worker refused, or null when the request may simply be sent again. */
  refusalOf: (error: unknown) => string | null
  online: () => boolean
}

export type EntrySync = ReturnType<typeof createEntrySync>

const slotId = (slot: LogSlot) => `${slot.personId}|${slot.fieldId}|${slot.locationId}|${slot.date}`

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * Everything on the page that the person asked for and the Worker has not accepted. It lives as long as the page,
 * not as long as a field or a cache entry, so leaving Today never drops it; a reload does. Each entry's changes
 * reach the Worker one at a time and in order, and one stays listed until the Worker accepts or refuses it.
 */
export function createEntrySync(deps: EntrySyncDeps) {
  const states = new Map<string, { slot: LogSlot; state: SlotState }>()
  const listeners = new Map<string, Set<() => void>>()
  const watchers = new Set<() => void>()
  // Bumped by `clear`, so an answer to a request sent before it changes nothing.
  let generation = 0

  const get = (slot: LogSlot): SlotState => states.get(slotId(slot))?.state ?? IDLE
  const pending = () => [...states.values()].reduce((sum, { state }) => sum + state.ops.length, 0)

  function put(slot: LogSlot, state: SlotState) {
    const id = slotId(slot)
    const saved = state.ops.length === 0 && !state.sending && state.refusal === null
    if (saved) states.delete(id)
    else states.set(id, { slot, state: { ...state, stalled: state.ops.length === 0 ? null : state.stalled } })
    for (const listener of listeners.get(id) ?? []) listener()
    for (const watcher of watchers) watcher()
  }

  function pump(slot: LogSlot) {
    const state = get(slot)
    const op = state.ops[0]
    if (!op || state.sending || state.stalled) return
    if (!deps.online()) return put(slot, { ...state, stalled: 'offline' })
    put(slot, { ...state, sending: true })
    const sent = generation
    deps.send(slot, op).then(
      async (entry) => {
        if (sent !== generation) return
        await deps.accepted(slot, entry)
        if (sent === generation) finish(slot, op, null)
      },
      (error: unknown) => {
        if (sent !== generation) return
        const message = deps.refusalOf(error)
        if (message !== null) finish(slot, op, { message, value: op.kind === 'set' ? op.value : op.at })
        else put(slot, { ...get(slot), sending: false, stalled: deps.online() ? 'failed' : 'offline' })
      },
    )
  }

  function finish(slot: LogSlot, op: LogOp, refusal: Refusal | null) {
    const state = get(slot)
    put(slot, { ...state, ops: state.ops.filter((queued) => queued !== op), sending: false, refusal: refusal ?? state.refusal })
    pump(slot)
  }

  /** The person did something in the field: that is also the moment to try again whatever is stuck. */
  function act(slot: LogSlot, change: (state: SlotState) => readonly LogOp[]) {
    const state = get(slot)
    put(slot, { ...state, ops: change(state), stalled: null, refusal: null })
    pump(slot)
  }

  return {
    get,
    subscribe(slot: LogSlot, listener: () => void) {
      const id = slotId(slot)
      const set = listeners.get(id) ?? new Set()
      set.add(listener)
      listeners.set(id, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(id)
      }
    },
    /** A committed value. One not sent yet is replaced; one already out is followed, since it may still land. */
    set(slot: LogSlot, value: LogValue | null, held: LogValue | null) {
      act(slot, ({ ops, sending }) => {
        const out = sending ? ops.slice(0, 1) : []
        return out.length === 0 && sameValue(value, held) ? out : [...out, { kind: 'set', value }]
      })
    },
    /** The text being typed is what the Worker holds again, so nothing that is not out yet needs sending. */
    revert(slot: LogSlot, value: LogValue | null, held: LogValue | null) {
      const state = get(slot)
      if (!state.sending && state.ops.length > 0 && sameValue(value, held)) put(slot, { ...state, ops: [] })
    },
    add: (slot: LogSlot, at: string) => act(slot, ({ ops }) => [...ops, { kind: 'add', at }]),
    remove: (slot: LogSlot, at: string) => act(slot, ({ ops }) => [...ops, { kind: 'remove', at }]),
    retry: (slot: LogSlot) => act(slot, ({ ops }) => ops),
    /** The connection is back: send everything that was waiting or had failed. */
    resumeAll() {
      for (const { slot, state } of states.values()) {
        if (state.stalled === null) continue
        put(slot, { ...state, stalled: null })
        pump(slot)
      }
    },
    /** How many entries hold something the Worker has not accepted, or a refusal still shown. */
    unsaved: () => states.size,
    /** How many changes the Worker has not accepted yet, the one out included. */
    pending,
    /** Calls `watcher` after any change to any entry. */
    watch(watcher: () => void) {
      watchers.add(watcher)
      return () => {
        watchers.delete(watcher)
      }
    },
    /**
     * Forgets everything, such as when the person on a shared device changes. Nothing listed is sent, and the answer
     * to a request already out is ignored. Returns how many changes were not accepted.
     */
    clear() {
      const dropped = pending()
      generation += 1
      const slots = [...states.values()].map(({ slot }) => slot)
      states.clear()
      for (const slot of slots) {
        for (const listener of listeners.get(slotId(slot)) ?? []) listener()
      }
      for (const watcher of watchers) watcher()
      return dropped
    },
  }
}

export function phaseOf(state: SlotState): Phase {
  if (state.ops.length === 0) return null
  if (state.stalled === 'offline') return 'waiting'
  if (state.stalled === 'failed') return 'failed'
  return 'saving'
}

/** The value to show: the last one the person committed, else what the Worker holds. */
export function shownValue(state: SlotState, held: LogValue | null): LogValue | null {
  const last = state.ops.findLast((op) => op.kind === 'set')
  return last?.kind === 'set' ? last.value : held
}

/** The Worker's list with the person's taps and removals applied in the order they were made. */
export function shownTimes(state: SlotState, held: readonly string[]): string[] {
  const times = new Set(held)
  for (const op of state.ops) {
    if (op.kind === 'add') times.add(op.at)
    else if (op.kind === 'remove') times.delete(op.at)
  }
  return [...times].toSorted()
}

export const unsavedTimes = (state: SlotState) => state.ops.filter((op) => op.kind === 'add').length
