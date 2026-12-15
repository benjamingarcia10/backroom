import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LogEntryView } from '../../src/shared/api.ts'
import { createEntrySync, phaseOf, shownTimes, shownValue, unsavedTimes, type LogOp, type LogSlot } from '../../src/app/pages/Log/entrySync.ts'

const slot: LogSlot = { personId: 'per-teo@example.com', fieldId: 'field-count', locationId: 'loc-main', date: '2026-03-08' }
const other: LogSlot = { ...slot, fieldId: 'field-times' }
const HOUR = 60 * 60 * 1000

class Refused extends Error {}

interface Call {
  slot: LogSlot
  op: LogOp
  accept: (entry?: LogEntryView | null) => Promise<void>
  fail: (error?: unknown) => Promise<void>
}

const flush = async () => {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve()
}

/** A Worker the test answers by hand, one request at a time. */
function harness() {
  const calls: Call[] = []
  const accepted: Array<{ slot: LogSlot; entry: LogEntryView | null }> = []
  let online = true
  const sync = createEntrySync({
    send: (target, op) =>
      new Promise((resolve, reject) => {
        calls.push({
          slot: target,
          op,
          accept: async (entry = null) => {
            resolve(entry)
            await flush()
          },
          fail: async (error = new TypeError('Failed to fetch')) => {
            reject(error)
            await flush()
          },
        })
      }),
    accepted: async (target, entry) => {
      accepted.push({ slot: target, entry })
    },
    refusalOf: (error) => (error instanceof Refused ? error.message : null),
    online: () => online,
  })
  return {
    sync,
    calls,
    accepted,
    last: () => {
      const call = calls.at(-1)
      if (!call) throw new Error('nothing was sent')
      return call
    },
    goOffline: () => {
      online = false
    },
    goOnline: () => {
      online = true
      sync.resumeAll()
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a value in a log field', () => {
  it('counts as saved only once the Worker accepted it', async () => {
    const { sync, calls, last } = harness()
    sync.set(slot, 7, 5)
    expect(calls.map((call) => call.op)).toEqual([{ kind: 'set', value: 7 }])
    expect(phaseOf(sync.get(slot))).toBe('saving')
    expect(shownValue(sync.get(slot), 5)).toBe(7)
    await last().accept()
    expect(phaseOf(sync.get(slot))).toBeNull()
    expect(sync.get(slot).ops).toEqual([])
  })

  it('stays not saved after a failure until the person acts, and then sends the same value again', async () => {
    const { sync, calls, last } = harness()
    sync.set(slot, 7, 5)
    await last().fail()
    expect(phaseOf(sync.get(slot))).toBe('failed')
    expect(calls).toHaveLength(1)
    sync.retry(slot)
    expect(calls.map((call) => call.op)).toEqual([
      { kind: 'set', value: 7 },
      { kind: 'set', value: 7 },
    ])
    await last().accept()
    expect(phaseOf(sync.get(slot))).toBeNull()
  })

  it('keeps a failed value as not saved long after every cache would have let it go', async () => {
    vi.useFakeTimers()
    const { sync, last } = harness()
    const unsubscribe = sync.subscribe(slot, () => {})
    sync.set(slot, 9, 7)
    await last().fail()
    unsubscribe()
    await vi.advanceTimersByTimeAsync(3 * HOUR)
    expect(phaseOf(sync.get(slot))).toBe('failed')
    expect(shownValue(sync.get(slot), 7)).toBe(9)
  })

  it('shows a refusal with its reason and does not send that value again by itself', async () => {
    const { sync, calls, last } = harness()
    sync.set(slot, 999, null)
    await last().fail(new Refused('The till says that is too many.'))
    expect(sync.get(slot).refusal).toEqual({ message: 'The till says that is too many.', value: 999 })
    expect(sync.get(slot).ops).toEqual([])
    sync.resumeAll()
    expect(calls).toHaveLength(1)
  })

  it('waits while offline and sends by itself when the connection is back', async () => {
    const { sync, calls, last, goOffline, goOnline } = harness()
    goOffline()
    sync.set(slot, 42, 10)
    expect(calls).toHaveLength(0)
    expect(phaseOf(sync.get(slot))).toBe('waiting')
    goOnline()
    expect(calls).toHaveLength(1)
    await last().accept()
    expect(phaseOf(sync.get(slot))).toBeNull()
  })

  it('a request that fails because the connection went is waiting, not failed', async () => {
    const { sync, last, goOffline } = harness()
    sync.set(slot, 42, 10)
    goOffline()
    await last().fail()
    expect(phaseOf(sync.get(slot))).toBe('waiting')
  })

  it('sends the original value again after a different one that was already out', async () => {
    const { sync, calls, last } = harness()
    sync.set(slot, 7, 5)
    sync.set(slot, 5, 5)
    expect(calls).toHaveLength(1)
    await last().accept()
    expect(calls.map((call) => call.op)).toEqual([
      { kind: 'set', value: 7 },
      { kind: 'set', value: 5 },
    ])
    await last().accept()
    expect(sync.get(slot).ops).toEqual([])
  })

  it('has nothing left to save when the person types back what the Worker holds', async () => {
    const { sync, calls, last } = harness()
    sync.set(slot, 9, 5)
    await last().fail()
    sync.revert(slot, 5, 5)
    expect(phaseOf(sync.get(slot))).toBeNull()
    sync.set(slot, 5, 5)
    expect(calls).toHaveLength(1)
  })

  it('keeps no state for a field once everything in it is saved', async () => {
    const { sync, last } = harness()
    sync.set(slot, 7, 5)
    await last().accept()
    expect(sync.unsaved()).toBe(0)
  })
})

describe('a times field', () => {
  const early = '2026-03-08T09:00:00.000Z'
  const later = '2026-03-08T11:00:00.000Z'
  const now = '2026-03-08T12:00:00.000Z'

  it('keeps two taps that both failed, counts them, and sends both on retry', async () => {
    const { sync, calls, last } = harness()
    sync.add(other, early)
    await last().fail()
    sync.add(other, later)
    await last().fail()
    expect(phaseOf(sync.get(other))).toBe('failed')
    expect(unsavedTimes(sync.get(other))).toBe(2)
    sync.retry(other)
    await last().accept()
    await last().accept()
    expect(calls.slice(-2).map((call) => call.op)).toEqual([
      { kind: 'add', at: early },
      { kind: 'add', at: later },
    ])
    expect(sync.get(other).ops).toEqual([])
  })

  it('offline, a tap then a removal are sent in that order on reconnect, one moment each', async () => {
    const { sync, calls, last, goOffline, goOnline } = harness()
    goOffline()
    sync.add(other, now)
    sync.remove(other, early)
    expect(shownTimes(sync.get(other), [early, later])).toEqual([later, now])
    expect(phaseOf(sync.get(other))).toBe('waiting')
    goOnline()
    await last().accept()
    await last().accept()
    expect(calls.map((call) => call.op)).toEqual([
      { kind: 'add', at: now },
      { kind: 'remove', at: early },
    ])
  })

  it('a failed removal is not saved, and is sent again as the same removal with a tap made since kept after it', async () => {
    const { sync, calls, last } = harness()
    sync.remove(other, early)
    await last().fail()
    expect(phaseOf(sync.get(other))).toBe('failed')
    expect(shownTimes(sync.get(other), [early])).toEqual([])
    sync.add(other, now)
    expect(shownTimes(sync.get(other), [early])).toEqual([now])
    await last().fail()
    sync.retry(other)
    await last().accept()
    await last().accept()
    expect(calls.map((call) => call.op)).toEqual([
      { kind: 'remove', at: early },
      { kind: 'remove', at: early },
      { kind: 'remove', at: early },
      { kind: 'add', at: now },
    ])
    expect(sync.get(other).ops).toEqual([])
  })

  it('a removal made while a tap is out waits for it, so the tap is not lost', async () => {
    const { sync, calls, last } = harness()
    sync.add(other, now)
    sync.remove(other, early)
    expect(calls).toHaveLength(1)
    expect(shownTimes(sync.get(other), [early])).toEqual([now])
    await last().accept()
    expect(calls.map((call) => call.op)).toEqual([
      { kind: 'add', at: now },
      { kind: 'remove', at: early },
    ])
  })
})

describe('clearing the record when the person on a shared device changes', () => {
  it('drops every change, sends none of them, and ignores the answer to one already out', async () => {
    const { sync, calls, accepted, last } = harness()
    sync.set(slot, 4, null)
    sync.set(slot, 5, null)
    sync.add(other, '2026-03-08T15:00:00.000Z')
    expect(calls).toHaveLength(2)
    expect(sync.pending()).toBe(3)

    const watched = vi.fn()
    sync.watch(watched)
    expect(sync.clear()).toBe(3)
    expect(watched).toHaveBeenCalled()
    expect(sync.pending()).toBe(0)
    expect(phaseOf(sync.get(slot))).toBeNull()

    await calls[0]?.accept({ fieldId: slot.fieldId, personId: slot.personId, locationId: slot.locationId, date: slot.date, value: 4, updatedAt: '', updatedByName: null })
    await last().fail(new Refused('Someone else is using this device now.'))
    expect(accepted).toHaveLength(0)
    expect(calls).toHaveLength(2)
    expect(sync.get(slot)).toEqual(sync.get(other))
    expect(sync.get(other).refusal).toBeNull()
  })
})
