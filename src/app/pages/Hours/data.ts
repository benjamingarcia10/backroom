import { useQuery } from '@tanstack/react-query'
import type { HoursReport } from '../../../shared/api.ts'
import type { IsoDate } from '../../../shared/time.ts'
import { api } from '../../lib/api.ts'

export interface HoursFilter {
  /** The first day of the pay period. */
  period: IsoDate
  /** Null for every location. */
  locationId: string | null
}

function search({ period, locationId }: HoursFilter): string {
  const params = new URLSearchParams({ date: period })
  if (locationId) params.set('location', locationId)
  return params.toString()
}

/**
 * Hours for one pay period. The key sits under the schedule's own, so every
 * shift edit, publish or reassignment refetches it.
 */
export function useHours(filter: HoursFilter) {
  return useQuery({
    queryKey: ['schedule', 'hours', filter.period, filter.locationId],
    queryFn: () => api<HoursReport>(`/hours?${search(filter)}`),
  })
}

export function exportUrl(filter: HoursFilter): string {
  return `/api/hours/export?${search(filter)}`
}
