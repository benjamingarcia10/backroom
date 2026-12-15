import { useCallback, useSyncExternalStore } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  LogDayResponse,
  LogEntrySaved,
  LogEntryView,
  LogFieldSaved,
  LogFieldsResponse,
  LogTodayResponse,
  LogTrendResponse,
} from '../../../shared/api.ts'
import type { LogFieldInput, LogFieldUpdateInput } from '../../../shared/schemas.ts'
import type { IsoDate } from '../../../shared/time.ts'
import { api, ApiRequestError } from '../../lib/api.ts'
import { currentActing, watchActing } from '../../lib/pinGate.ts'
import { createEntrySync, type EntrySync, type LogOp, type LogSlot } from './entrySync.ts'

const LOG = 'log'
const logTodayKey = (personId: string) => [LOG, 'today', personId] as const
const fieldsKey = [LOG, 'fields'] as const

/** A person's own log on Today: on a shared device, the acting person's. Reading it writes nothing. */
export function useLogToday(personId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: logTodayKey(personId ?? ''),
    queryFn: () => api<LogTodayResponse>('/log/today', { actingAs: personId ?? '' }),
    enabled: enabled && personId !== null,
  })
}

/** One day's log for a manager. Pass null to wait. */
export function useLogDay(date: IsoDate | null) {
  return useQuery({ queryKey: [LOG, 'day', date], queryFn: () => api<LogDayResponse>(`/log/day?date=${date}`), enabled: date !== null })
}

export function useLogFields(enabled = true) {
  return useQuery({ queryKey: fieldsKey, queryFn: () => api<LogFieldsResponse>('/log/fields'), enabled })
}

export function useLogTrend(range: { fieldId: string; from: IsoDate; to: IsoDate } | null) {
  return useQuery({
    queryKey: [LOG, 'trend', range],
    queryFn: () => api<LogTrendResponse>(`/log/trend?fieldId=${encodeURIComponent(range?.fieldId ?? '')}&from=${range?.from}&to=${range?.to}`),
    enabled: range !== null,
  })
}

const sameSlot = (entry: LogEntryView, slot: LogSlot) => entry.fieldId === slot.fieldId && entry.locationId === slot.locationId

/** Puts an entry, or its absence, into Today's cached log, unless the answer is for another person or day. */
function placeEntry(log: LogTodayResponse | undefined, slot: LogSlot, entry: LogEntryView | null) {
  if (!log || log.date !== slot.date) return log
  if (entry && (entry.personId !== slot.personId || entry.date !== slot.date)) return log
  const others = log.entries.filter((other) => !sameSlot(other, slot))
  return { ...log, entries: entry ? [...others, entry] : others }
}

function sendOp(slot: LogSlot, op: LogOp) {
  const answer = (path: string, method: string, body: object) =>
    api<LogEntrySaved>(path, { method, body: { ...slot, ...body }, actingAs: slot.personId }).then((saved) => saved.entry)
  switch (op.kind) {
    case 'set':
      return answer('/log/entries', 'PUT', { value: op.value })
    case 'add':
      return answer('/log/stamps', 'POST', { at: op.at })
    case 'remove':
      return answer('/log/stamps', 'DELETE', { at: op.at })
  }
}

/** Sending the same request again may help with these; any other answer from the Worker is its refusal. */
const RETRYABLE = new Set([401, 408, 429])

function refusalOf(error: unknown) {
  if (!(error instanceof ApiRequestError) || error.status >= 500 || RETRYABLE.has(error.status)) return null
  return error.fields.value ?? error.fields.at ?? error.message
}

const syncs = new WeakMap<QueryClient, EntrySync>()

/** The page's one record of unsaved log changes. It lives as long as the query client, which is as long as the page. */
function entrySync(queryClient: QueryClient) {
  let sync = syncs.get(queryClient)
  if (sync) return sync
  sync = createEntrySync({
    send: sendOp,
    accepted: async (slot, entry) => {
      // A Today read that left before this write must not land on top of its answer.
      await queryClient.cancelQueries({ queryKey: logTodayKey(slot.personId) })
      queryClient.setQueryData<LogTodayResponse>(logTodayKey(slot.personId), (log) => placeEntry(log, slot, entry))
      void queryClient.invalidateQueries({ queryKey: [LOG, 'day'] })
    },
    refusalOf,
    online: () => navigator.onLine,
  })
  window.addEventListener('online', sync.resumeAll)
  forgetEachTurn(queryClient, sync)
  syncs.set(queryClient, sync)
  return sync
}

/**
 * On a shared device the person changes without a reload. When a turn ends, nothing typed under that person may
 * stay on the page or be sent later under the next one, so the record is emptied and their log forgotten. A turn
 * ended with Done has already asked what to do about unsaved changes; one that ran out says what was lost.
 */
function forgetEachTurn(queryClient: QueryClient, sync: EntrySync) {
  let turn = currentActing()
  watchActing((next) => {
    const ended = turn
    turn = next
    if (!ended || ended.personId === next?.personId) return
    const changes = sync.clear()
    queryClient.removeQueries({ queryKey: logTodayKey(ended.personId) })
    if (changes > 0) setLost({ name: ended.displayName, changes })
  })
}

/** Changes a person on a shared device made and the Worker never accepted, because their turn ended first. */
export interface LostChanges {
  name: string
  changes: number
}

let lost: LostChanges | null = null
const lostListeners = new Set<() => void>()

function setLost(next: LostChanges | null) {
  lost = next
  for (const listener of lostListeners) listener()
}

function subscribeLost(listener: () => void) {
  lostListeners.add(listener)
  return () => {
    lostListeners.delete(listener)
  }
}

/**
 * For the end of a turn on a shared device: how many log changes are not saved yet, a way to drop them, and what was
 * lost when a turn ran out with changes unsaved, until it is dismissed.
 */
export function useLogTurn() {
  const sync = entrySync(useQueryClient())
  const pending = useSyncExternalStore(sync.watch, sync.pending)
  const lostChanges = useSyncExternalStore(subscribeLost, () => lost)
  return { pending, discard: sync.clear, lost: lostChanges, dismissLost: () => setLost(null) }
}

/** One log field's unsaved changes, and the page's record to add to them. */
export function useEntrySync(slot: LogSlot) {
  const sync = entrySync(useQueryClient())
  const { personId, fieldId, locationId, date } = slot
  const subscribe = useCallback(
    (listener: () => void) => sync.subscribe({ personId, fieldId, locationId, date }, listener),
    [sync, personId, fieldId, locationId, date],
  )
  const state = useSyncExternalStore(subscribe, () => sync.get(slot))
  return { sync, state }
}

/** Adding, editing, archiving and ordering fields. Every log view reads the fields, so each change refreshes them all. */
export function useLogFieldChanges() {
  const queryClient = useQueryClient()
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: [LOG] })
  return {
    add: useMutation({ mutationFn: (input: LogFieldInput) => api<LogFieldSaved>('/log/fields', { method: 'POST', body: input }), onSuccess }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: LogFieldUpdateInput }) =>
        api<LogFieldSaved>(`/log/fields/${id}`, { method: 'PUT', body: input }),
      onSuccess,
    }),
    archive: useMutation({
      mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
        api<LogFieldSaved>(`/log/fields/${id}/archived`, { method: 'PUT', body: { archived } }),
      onSuccess,
    }),
    reorder: useMutation({
      mutationFn: (ids: string[]) => api<LogFieldsResponse>('/log/field-order', { method: 'PUT', body: { ids } }),
      onMutate: (ids) => {
        queryClient.setQueryData<LogFieldsResponse>(fieldsKey, (list) =>
          list ? { fields: list.fields.toSorted((a, b) => rank(ids, a.id) - rank(ids, b.id)) } : list,
        )
      },
      onSuccess,
    }),
  }
}

const rank = (ids: string[], id: string) => {
  const at = ids.indexOf(id)
  return at === -1 ? Number.MAX_SAFE_INTEGER : at
}
