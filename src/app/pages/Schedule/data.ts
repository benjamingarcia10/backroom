import { useEffect } from 'react'
import { keepPreviousData, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  MyShiftsResponse,
  ScheduleWeekResponse,
  ShiftSaved,
  ShiftSummary,
  WeekCopied,
  WeekPublished,
  WorkplaceResponse,
} from '../../../shared/api.ts'
import { addDays, type IsoDate, type Minutes } from '../../../shared/time.ts'
import type { Conflict } from '../../../shared/conflicts.ts'
import { api, ApiRequestError } from '../../lib/api.ts'

const SCHEDULE = 'schedule'
const mutationKey = [SCHEDULE] as const

export const weekKey = (locationId: string, weekStart: IsoDate) => [SCHEDULE, 'week', locationId, weekStart] as const
export const myShiftsKey = [SCHEDULE, 'mine'] as const

export function useWorkplace() {
  return useQuery({ queryKey: ['workplace'], queryFn: () => api<WorkplaceResponse>('/workplace') })
}

const weekQuery = (locationId: string, weekStart: IsoDate) => ({
  queryKey: weekKey(locationId, weekStart),
  queryFn: () => api<ScheduleWeekResponse>(`/schedule/week?location=${encodeURIComponent(locationId)}&date=${weekStart}`),
})

export function useWeek(locationId: string, weekStart: IsoDate) {
  const queryClient = useQueryClient()
  // The weeks on either side are fetched ahead, so stepping to one shows it at once.
  useEffect(() => {
    for (const offset of [-7, 7]) {
      void queryClient.prefetchQuery({ ...weekQuery(locationId, addDays(weekStart, offset)), staleTime: 30_000 })
    }
  }, [queryClient, locationId, weekStart])
  return useQuery(weekQuery(locationId, weekStart))
}

/** The signed-in person's published shifts from today on. Pass false while the schedule module is off. */
export function useMyShifts(enabled = true) {
  return useQuery({ queryKey: myShiftsKey, queryFn: () => api<MyShiftsResponse>('/schedule/mine'), enabled })
}

/**
 * The person's published shifts from one day to another, for a month calendar.
 * The month before stays on screen while the next one loads: a shift belongs to
 * its date, so it is right wherever it shows.
 */
export function useMyShiftsBetween(from: IsoDate, to: IsoDate) {
  return useQuery({
    queryKey: [...myShiftsKey, from, to],
    queryFn: () => api<MyShiftsResponse>(`/schedule/mine?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
  })
}

/** True while any schedule change is on its way to the server. */
export function useSaving(): boolean {
  return useIsMutating({ mutationKey }) > 0
}

export interface ShiftFields {
  personId: string
  date: IsoDate
  starts: Minutes
  ends: Minutes
  note: string | null
}

/** A shift shown before the server has stored it. It cannot be edited until it has a real id. */
/**
 * The conflicts a refused save came back with, or null when it was refused
 * for another reason. Show them, and send the save again with `override: true`
 * once the manager has chosen to keep the shift.
 */
export function heldConflicts(error: unknown): Conflict[] | null {
  return error instanceof ApiRequestError && error.code === 'conflicts' ? error.conflicts : null
}

const involves = (conflict: Conflict, shiftId: string) =>
  conflict.shiftId === shiftId || (conflict.kind === 'double_booking' && conflict.other.id === shiftId)

export function isUnsaved(shift: Pick<ShiftSummary, 'id'>): boolean {
  return shift.id.startsWith('unsaved-')
}

function inOrder(shifts: ShiftSummary[], week: ScheduleWeekResponse): ShiftSummary[] {
  const names = new Map(week.people.map((person) => [person.id, person.displayName]))
  return shifts.toSorted(
    (a, b) =>
      a.date.localeCompare(b.date) || a.starts - b.starts || (names.get(a.personId) ?? '').localeCompare(names.get(b.personId) ?? ''),
  )
}

/**
 * The versions this browser's own saves have produced, keyed by the shift and
 * the version each save was made against. A change made while an earlier one
 * was still on its way names the version the earlier one started from, and
 * this follows it forward. It never follows a version someone else made, so
 * their change is not written over unseen.
 */
const ownChanges = new Map<string, number>()

function versionToSend(id: string, version: number): number {
  let current = version
  for (let next = ownChanges.get(`${id}:${current}`); next !== undefined; next = ownChanges.get(`${id}:${current}`)) current = next
  return current
}

/**
 * Changes to one location's week. Each shows on screen at once and is undone
 * if the server refuses it. They reach the server one at a time, in order, so
 * a second change to a shift always carries the version the first one made.
 */
export function useWeekMutations(locationId: string, weekStart: IsoDate) {
  const queryClient = useQueryClient()
  const key = weekKey(locationId, weekStart)
  const scope = { id: key.join('|') }

  const read = () => queryClient.getQueryData<ScheduleWeekResponse>(key)
  // A changed shift loses its marks until the server has checked it again, so a moved shift never shows the reason it left behind.
  const write = (change: (shifts: ShiftSummary[]) => ShiftSummary[], changedId?: string) =>
    queryClient.setQueryData<ScheduleWeekResponse>(
      key,
      (week) =>
        week && {
          ...week,
          shifts: inOrder(change(week.shifts), week),
          conflicts: changedId ? week.conflicts.filter((conflict) => !involves(conflict, changedId)) : week.conflicts,
        },
    )

  async function begin(change: (shifts: ShiftSummary[]) => ShiftSummary[], changedId?: string) {
    await queryClient.cancelQueries({ queryKey: key })
    const previous = read()
    write(change, changedId)
    return { previous }
  }
  const undo = (_error: unknown, _variables: unknown, context: { previous: ScheduleWeekResponse | undefined } | undefined) => {
    if (context?.previous) queryClient.setQueryData(key, context.previous)
  }
  const settle = () => {
    // A refetch while another change is still in flight would briefly show the week without it.
    if (queryClient.isMutating({ mutationKey }) > 1) return
    void queryClient.invalidateQueries({ queryKey: [SCHEDULE] })
  }

  const create = useMutation({
    mutationKey,
    scope,
    mutationFn: ({ fields, override }: { fields: ShiftFields; unsavedId: string; override?: boolean }) =>
      api<ShiftSaved>('/schedule/shifts', { method: 'POST', body: { locationId, ...fields, override } }),
    onMutate: ({ fields, unsavedId }) => begin((shifts) => [...shifts, { id: unsavedId, version: 0, ...fields }]),
    onSuccess: ({ shift }, { unsavedId }) => write((shifts) => shifts.map((existing) => (existing.id === unsavedId ? shift : existing))),
    onError: undo,
    onSettled: settle,
  })

  const update = useMutation({
    mutationKey,
    scope,
    mutationFn: async ({ id, version, fields, override }: { id: string; version: number; fields: ShiftFields; override?: boolean }) => {
      const sent = versionToSend(id, version)
      const saved = await api<ShiftSaved>(`/schedule/shifts/${id}`, { method: 'PUT', body: { version: sent, ...fields, override } })
      ownChanges.set(`${id}:${sent}`, saved.shift.version)
      return saved
    },
    onMutate: ({ id, fields }) => begin((shifts) => shifts.map((shift) => (shift.id === id ? { ...shift, ...fields } : shift)), id),
    onSuccess: ({ shift }) => write((shifts) => shifts.map((existing) => (existing.id === shift.id ? shift : existing))),
    onError: undo,
    onSettled: settle,
  })

  const remove = useMutation({
    mutationKey,
    scope,
    mutationFn: ({ id, version }: { id: string; version: number }) =>
      api(`/schedule/shifts/${id}?version=${versionToSend(id, version)}`, { method: 'DELETE' }),
    onMutate: ({ id }) => begin((shifts) => shifts.filter((shift) => shift.id !== id), id),
    onError: undo,
    onSettled: settle,
  })

  const publish = useMutation({
    mutationKey,
    scope,
    mutationFn: () => api<WeekPublished>('/schedule/weeks/publish', { method: 'POST', body: { locationId, weekStart } }),
    onSuccess: (published) => {
      queryClient.setQueryData<ScheduleWeekResponse>(key, (week) => week && { ...week, ...published })
    },
    onSettled: settle,
  })

  const copy = useMutation({
    mutationKey,
    scope,
    mutationFn: () => api<WeekCopied>('/schedule/weeks/copy', { method: 'POST', body: { locationId, weekStart } }),
    onSettled: settle,
  })

  return { create, update, remove, publish, copy, reload: () => queryClient.invalidateQueries({ queryKey: key }) }
}

export type WeekMutations = ReturnType<typeof useWeekMutations>

let unsavedCount = 0
export function nextUnsavedId(): string {
  return `unsaved-${++unsavedCount}`
}
