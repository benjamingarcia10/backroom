import { MutationObserver, skipToken, useMutation, useMutationState, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type {
  LogDayResponse,
  LogEntrySaved,
  LogEntryView,
  LogFieldSaved,
  LogFieldsResponse,
  LogTodayResponse,
  LogTrendResponse,
} from '../../../shared/api.ts'
import type { LogEntryInput, LogFieldInput, LogFieldUpdateInput, LogStampInput } from '../../../shared/schemas.ts'
import type { LogValue } from '../../../shared/log.ts'
import type { IsoDate } from '../../../shared/time.ts'
import { api, ApiRequestError } from '../../lib/api.ts'

const LOG = 'log'
export const logTodayKey = [LOG, 'today'] as const
const fieldsKey = [LOG, 'fields'] as const

/** The person's own log on Today. Reading it writes nothing. */
export function useLogToday(enabled: boolean) {
  return useQuery({ queryKey: logTodayKey, queryFn: () => api<LogTodayResponse>('/log/today'), enabled })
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

const HOUR = 60 * 60 * 1000

export interface LogSlot {
  fieldId: string
  locationId: string
  date: string
}

const slotId = (slot: LogSlot) => `${slot.fieldId}|${slot.locationId}|${slot.date}`
const saveKey = (slot: LogSlot) => [LOG, 'save', slotId(slot)] as const
const stampKey = (slot: LogSlot) => [LOG, 'stamp', slotId(slot)] as const
const wantedKey = (slot: LogSlot) => [LOG, 'wanted', slotId(slot)] as const
const removalsKey = (slot: LogSlot) => [LOG, 'removals', slotId(slot)] as const
const refusalKey = (slot: LogSlot) => [LOG, 'refusal', slotId(slot)] as const
/** Writes for one entry reach the Worker one at a time, so a later answer never lands under an earlier one. */
const writeScope = (slot: LogSlot) => ({ id: `log-entry:${slotId(slot)}` })

/** What the person last committed in a field and the Worker has not accepted yet. */
export interface Wanted {
  value: LogValue | null
}

/** The Worker's reason for refusing a value. It belongs to that value only. */
export interface Refusal {
  message: string
  value: unknown
}

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The message the Worker gave for the value, or null when the refusal was about something else. */
export const valueMessage = (error: unknown) => (error instanceof ApiRequestError ? (error.fields.value ?? error.fields.at ?? null) : null)

const sameSlot = (entry: LogEntryView, input: { fieldId: string; locationId: string }) =>
  entry.fieldId === input.fieldId && entry.locationId === input.locationId

/** Puts an entry, or its absence, into Today's cached log. */
function placeEntry(log: LogTodayResponse | undefined, input: { fieldId: string; locationId: string }, entry: LogEntryView | null) {
  if (!log) return log
  const others = log.entries.filter((other) => !sameSlot(other, input))
  return { ...log, entries: entry ? [...others, entry] : others }
}

/*
 * What the person has asked for but the Worker has not accepted lives in the query cache (`wanted`, `removals`)
 * and the mutation cache (what is in flight, waiting for a connection, or failed), not in a component, so it
 * survives leaving Today and coming back. Today's cached log only ever holds what the Worker accepted.
 */

const entryValue = (queryClient: QueryClient, slot: LogSlot): LogValue | null =>
  queryClient.getQueryData<LogTodayResponse>(logTodayKey)?.entries.find((entry) => sameSlot(entry, slot))?.value ?? null
const entryTimes = (queryClient: QueryClient, slot: LogSlot) => {
  const value = entryValue(queryClient, slot)
  return Array.isArray(value) ? value : []
}
const getWanted = (queryClient: QueryClient, slot: LogSlot) => queryClient.getQueryData<Wanted | null>(wantedKey(slot)) ?? null
const getRemovals = (queryClient: QueryClient, slot: LogSlot) => queryClient.getQueryData<string[]>(removalsKey(slot)) ?? []
const flying = (queryClient: QueryClient, slot: LogSlot) => queryClient.isMutating({ mutationKey: saveKey(slot) }) > 0
const settleDays = (queryClient: QueryClient) => void queryClient.invalidateQueries({ queryKey: [LOG, 'day'] })

function saveOptions(queryClient: QueryClient, slot: LogSlot) {
  return {
    mutationKey: saveKey(slot),
    scope: writeScope(slot),
    gcTime: HOUR,
    mutationFn: (input: LogEntryInput) => api<LogEntrySaved>('/log/entries', { method: 'PUT', body: input }),
    onSuccess: ({ entry }: LogEntrySaved, input: LogEntryInput) => {
      queryClient.setQueryData<LogTodayResponse>(logTodayKey, (log) => placeEntry(log, input, entry))
      queryClient.setQueryData<Refusal | null>(refusalKey(slot), null)
    },
    onError: (failure: unknown, input: LogEntryInput) => {
      const message = valueMessage(failure)
      if (message) queryClient.setQueryData<Refusal | null>(refusalKey(slot), { message, value: input.value })
    },
    onSettled: (_saved: LogEntrySaved | undefined, failure: unknown, input: LogEntryInput) => {
      settleDays(queryClient)
      // After the mutation has left the pending state, so the next write is not queued behind a finished one.
      setTimeout(() => afterSave(queryClient, slot, input, failure), 0)
    },
  }
}

function stampOptions(queryClient: QueryClient, slot: LogSlot) {
  return {
    mutationKey: stampKey(slot),
    scope: writeScope(slot),
    gcTime: HOUR,
    mutationFn: (input: LogStampInput) => api<LogEntrySaved>('/log/stamps', { method: 'POST', body: input }),
    onSuccess: ({ entry }: LogEntrySaved, input: LogStampInput) => {
      queryClient.setQueryData<LogTodayResponse>(logTodayKey, (log) => placeEntry(log, input, entry))
      queryClient.setQueryData<Refusal | null>(refusalKey(slot), null)
    },
    onError: (failure: unknown, input: LogStampInput) => {
      const message = valueMessage(failure)
      if (message) queryClient.setQueryData<Refusal | null>(refusalKey(slot), { message, value: input.at })
    },
    onSettled: () => settleDays(queryClient),
  }
}

const startSave = (queryClient: QueryClient, slot: LogSlot, value: unknown) =>
  void new MutationObserver(queryClient, saveOptions(queryClient, slot)).mutate({ ...slot, value }).catch(() => {})

function sendStamp(queryClient: QueryClient, slot: LogSlot, at: string) {
  void new MutationObserver(queryClient, stampOptions(queryClient, slot)).mutate({ ...slot, at }).catch(() => {})
}

/** Sends the committed value unless it is already what the Worker holds or a request is out. */
function sendWanted(queryClient: QueryClient, slot: LogSlot) {
  const wanted = getWanted(queryClient, slot)
  if (!wanted || flying(queryClient, slot)) return
  if (sameValue(wanted.value, entryValue(queryClient, slot))) queryClient.setQueryData<Wanted | null>(wantedKey(slot), null)
  else startSave(queryClient, slot, wanted.value)
}

/** Takes the instants off the list the Worker holds now, so a time added since is never taken off with them. */
function sendRemovals(queryClient: QueryClient, slot: LogSlot) {
  const removals = getRemovals(queryClient, slot)
  if (removals.length === 0 || flying(queryClient, slot)) return
  const held = entryTimes(queryClient, slot)
  const kept = held.filter((instant) => !removals.includes(instant))
  if (kept.length === held.length) queryClient.setQueryData<string[]>(removalsKey(slot), [])
  else startSave(queryClient, slot, kept.length > 0 ? kept : null)
}

function afterSave(queryClient: QueryClient, slot: LogSlot, input: LogEntryInput, failure: unknown) {
  const refused = failure ? valueMessage(failure) !== null : false
  const wanted = getWanted(queryClient, slot)
  if (!failure) {
    const held = entryTimes(queryClient, slot)
    queryClient.setQueryData<string[]>(
      removalsKey(slot),
      getRemovals(queryClient, slot).filter((instant) => held.includes(instant)),
    )
  } else if (refused) {
    queryClient.setQueryData<string[]>(removalsKey(slot), [])
    if (wanted && sameValue(wanted.value, input.value)) queryClient.setQueryData<Wanted | null>(wantedKey(slot), null)
  } else if (!wanted || sameValue(wanted.value, input.value)) {
    // Nothing newer to send: stay failed, so the person decides when to try again.
    return
  }
  sendWanted(queryClient, slot)
  if (!failure) sendRemovals(queryClient, slot)
}

/** The person finished with a value: leaving a field, choosing an answer. */
export function commitWanted(queryClient: QueryClient, slot: LogSlot, value: LogValue | null) {
  queryClient.setQueryData<Refusal | null>(refusalKey(slot), null)
  queryClient.setQueryData<Wanted | null>(wantedKey(slot), { value })
  sendWanted(queryClient, slot)
}

/** The value typed so far is what the Worker holds again, so there is nothing left to save. */
export function revertWanted(queryClient: QueryClient, slot: LogSlot, value: LogValue | null) {
  if (!flying(queryClient, slot) && sameValue(value, entryValue(queryClient, slot))) queryClient.setQueryData<Wanted | null>(wantedKey(slot), null)
}

export function removeTime(queryClient: QueryClient, slot: LogSlot, instant: string) {
  queryClient.setQueryData<Refusal | null>(refusalKey(slot), null)
  queryClient.setQueryData<string[]>(removalsKey(slot), [...new Set([...getRemovals(queryClient, slot), instant])])
  sendRemovals(queryClient, slot)
}

export function stampNow(queryClient: QueryClient, slot: LogSlot, at: string) {
  queryClient.setQueryData<Refusal | null>(refusalKey(slot), null)
  sendStamp(queryClient, slot, at)
}

/** Sends again everything in this field that is not saved. The Worker keeps one of each instant, so repeats are safe. */
export function retrySlot(queryClient: QueryClient, slot: LogSlot, failedStamps: string[]) {
  queryClient.setQueryData<Refusal | null>(refusalKey(slot), null)
  sendWanted(queryClient, slot)
  sendRemovals(queryClient, slot)
  for (const at of failedStamps) sendStamp(queryClient, slot, at)
}

export interface SlotSync {
  wanted: Wanted | null
  removals: string[]
  refusal: Refusal | null
  /** Instants being sent now, or waiting for a connection. */
  pendingStamps: string[]
  /** Instants the Worker has not got and nothing is sending. */
  failedStamps: string[]
  saving: boolean
  waiting: boolean
  failed: boolean
}

/** Everything about one field that is not the Worker's own answer, read from the caches that outlive the page. */
export function useSlotSync(slot: LogSlot): SlotSync {
  const wanted = useQuery<Wanted | null>({ queryKey: wantedKey(slot), queryFn: skipToken, gcTime: HOUR }).data ?? null
  const removals = useQuery<string[]>({ queryKey: removalsKey(slot), queryFn: skipToken, gcTime: HOUR }).data ?? []
  const refusal = useQuery<Refusal | null>({ queryKey: refusalKey(slot), queryFn: skipToken, gcTime: HOUR }).data ?? null
  const saves = useMutationState({
    filters: { mutationKey: saveKey(slot) },
    select: (mutation) => ({
      status: mutation.state.status,
      paused: mutation.state.isPaused,
      at: mutation.state.submittedAt,
      refused: valueMessage(mutation.state.error) !== null,
    }),
  })
  const stamps = useMutationState({
    filters: { mutationKey: stampKey(slot) },
    select: (mutation) => ({
      status: mutation.state.status,
      paused: mutation.state.isPaused,
      at: mutation.state.submittedAt,
      refused: valueMessage(mutation.state.error) !== null,
      instant: (mutation.state.variables as LogStampInput | undefined)?.at ?? '',
    }),
  })

  const latestStamp = new Map<string, (typeof stamps)[number]>()
  for (const stamp of stamps) {
    const seen = latestStamp.get(stamp.instant)
    if (!seen || stamp.at >= seen.at) latestStamp.set(stamp.instant, stamp)
  }
  const pendingStamps = [...latestStamp].filter(([, stamp]) => stamp.status === 'pending').map(([instant]) => instant)
  const failedStamps = [...latestStamp].filter(([, stamp]) => stamp.status === 'error' && !stamp.refused).map(([instant]) => instant)

  const savePending = saves.some((save) => save.status === 'pending')
  const latestSave = saves.reduce<(typeof saves)[number] | undefined>((latest, save) => (!latest || save.at >= latest.at ? save : latest), undefined)
  const saveFailed = (wanted !== null || removals.length > 0) && !savePending && latestSave?.status === 'error' && !latestSave.refused
  const waiting = [...saves, ...stamps].some((write) => write.status === 'pending' && write.paused)
  const saving = !waiting && (savePending || pendingStamps.length > 0)
  const failed = !waiting && (saveFailed || failedStamps.length > 0)
  return { wanted, removals, refusal, pendingStamps, failedStamps, saving, waiting, failed }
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
