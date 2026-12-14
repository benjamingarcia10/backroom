import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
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
import type { IsoDate } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'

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

/** Writes reach the Worker one at a time, so a later answer never lands under an earlier one. */
const ENTRY_WRITES = { id: 'log-entries' }

const sameSlot = (entry: LogEntryView, input: { fieldId: string; locationId: string }) =>
  entry.fieldId === input.fieldId && entry.locationId === input.locationId

/** Puts an entry, or its absence, into Today's cached log. */
function placeEntry(log: LogTodayResponse | undefined, input: { fieldId: string; locationId: string }, entry: LogEntryView | null) {
  if (!log) return log
  const others = log.entries.filter((other) => !sameSlot(other, input))
  return { ...log, entries: entry ? [...others, entry] : others }
}

/** How a write ended. It is reported for every write, even when a newer one has since been made. */
export type WriteOutcome = { ok: true; entry: LogEntryView | null } | { ok: false; failure: unknown }

export interface LogWrites {
  saved?: (input: LogEntryInput, outcome: WriteOutcome) => void
  stamped?: (input: LogStampInput, outcome: WriteOutcome) => void
}

/**
 * Saves and taps on Today. A tap on a times field shows at once and is taken
 * back if the Worker refuses it. A saved value replaces the cached one.
 */
export function useLogEntryChanges(writes?: LogWrites) {
  const queryClient = useQueryClient()
  const watching = useRef(writes)
  useEffect(() => {
    watching.current = writes
  })
  const settle = () => void queryClient.invalidateQueries({ queryKey: [LOG, 'day'] })

  const save = useMutation({
    scope: ENTRY_WRITES,
    mutationFn: (input: LogEntryInput) => api<LogEntrySaved>('/log/entries', { method: 'PUT', body: input }),
    onSuccess: ({ entry }, input) => {
      queryClient.setQueryData<LogTodayResponse>(logTodayKey, (log) => placeEntry(log, input, entry))
      watching.current?.saved?.(input, { ok: true, entry })
    },
    onError: (failure, input) => watching.current?.saved?.(input, { ok: false, failure }),
    onSettled: settle,
  })

  const stamp = useMutation({
    scope: ENTRY_WRITES,
    mutationFn: (input: LogStampInput) => api<LogEntrySaved>('/log/stamps', { method: 'POST', body: input }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: logTodayKey })
      const before = queryClient.getQueryData<LogTodayResponse>(logTodayKey)
      const current = before?.entries.find((entry) => sameSlot(entry, input))
      const times = Array.isArray(current?.value) ? current.value : []
      const shown: LogEntryView = {
        fieldId: input.fieldId,
        locationId: input.locationId,
        personId: current?.personId ?? '',
        date: input.date,
        value: [...new Set([...times, input.at])].toSorted(),
        updatedAt: input.at,
        updatedByName: null,
      }
      queryClient.setQueryData<LogTodayResponse>(logTodayKey, (log) => placeEntry(log, input, shown))
      return { before }
    },
    onError: (failure, input, context) => {
      queryClient.setQueryData(logTodayKey, context?.before)
      watching.current?.stamped?.(input, { ok: false, failure })
    },
    onSuccess: ({ entry }, input) => {
      queryClient.setQueryData<LogTodayResponse>(logTodayKey, (log) => placeEntry(log, input, entry))
      watching.current?.stamped?.(input, { ok: true, entry })
    },
    onSettled: settle,
  })

  return { save, stamp }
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
