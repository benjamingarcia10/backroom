import { useEffect } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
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
import { api } from '../../lib/api.ts'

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
 * Changes to one location's week. Each shows on screen at once and is undone
 * if the server refuses it. They reach the server one at a time, in order, so
 * a second change to a shift always carries the version the first one made.
 */
export function useWeekMutations(locationId: string, weekStart: IsoDate) {
  const queryClient = useQueryClient()
  const key = weekKey(locationId, weekStart)
  const scope = { id: key.join('|') }

  const read = () => queryClient.getQueryData<ScheduleWeekResponse>(key)
  const write = (change: (shifts: ShiftSummary[]) => ShiftSummary[]) =>
    queryClient.setQueryData<ScheduleWeekResponse>(key, (week) => week && { ...week, shifts: inOrder(change(week.shifts), week) })

  async function begin(change: (shifts: ShiftSummary[]) => ShiftSummary[]) {
    await queryClient.cancelQueries({ queryKey: key })
    const previous = read()
    write(change)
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
    mutationFn: ({ fields }: { fields: ShiftFields; unsavedId: string }) =>
      api<ShiftSaved>('/schedule/shifts', { method: 'POST', body: { locationId, ...fields } }),
    onMutate: ({ fields, unsavedId }) => begin((shifts) => [...shifts, { id: unsavedId, version: 0, ...fields }]),
    onSuccess: ({ shift }, { unsavedId }) => write((shifts) => shifts.map((existing) => (existing.id === unsavedId ? shift : existing))),
    onError: undo,
    onSettled: settle,
  })

  const update = useMutation({
    mutationKey,
    scope,
    mutationFn: ({ id, version, fields }: { id: string; version: number; fields: ShiftFields }) => {
      // An earlier change still in flight when this one was made has since raised the version.
      const latest = read()?.shifts.find((shift) => shift.id === id)?.version
      return api<ShiftSaved>(`/schedule/shifts/${id}`, { method: 'PUT', body: { version: Math.max(version, latest ?? 0), ...fields } })
    },
    onMutate: ({ id, fields }) => begin((shifts) => shifts.map((shift) => (shift.id === id ? { ...shift, ...fields } : shift))),
    onSuccess: ({ shift }) => write((shifts) => shifts.map((existing) => (existing.id === shift.id ? shift : existing))),
    onError: undo,
    onSettled: settle,
  })

  const remove = useMutation({
    mutationKey,
    scope,
    mutationFn: ({ id, version }: { id: string; version: number }) => {
      const latest = read()?.shifts.find((shift) => shift.id === id)?.version
      return api(`/schedule/shifts/${id}?version=${Math.max(version, latest ?? 0)}`, { method: 'DELETE' })
    },
    onMutate: ({ id }) => begin((shifts) => shifts.filter((shift) => shift.id !== id)),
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
