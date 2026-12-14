import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AvailabilityDay, AvailabilityResponse, PeopleResponse } from '../../../shared/api.ts'
import { api } from '../../lib/api.ts'

const key = (personId: string) => ['availability', personId] as const

export function useAvailability(personId: string) {
  return useQuery({ queryKey: key(personId), queryFn: () => api<AvailabilityResponse>(`/availability/${encodeURIComponent(personId)}`) })
}

/** The team, for a manager to pick whose week to edit. Pass false for staff, who may not list it. */
export function useTeam(enabled: boolean) {
  return useQuery({ queryKey: ['people'], queryFn: () => api<PeopleResponse>('/people'), enabled })
}

export function useSaveAvailability(personId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (days: AvailabilityDay[]) =>
      api<AvailabilityResponse>(`/availability/${encodeURIComponent(personId)}`, { method: 'PUT', body: { days } }),
    onSuccess: (saved) => {
      queryClient.setQueryData(key(personId), saved)
      // The schedule marks shifts against availability, so its weeks are read again.
      void queryClient.invalidateQueries({ queryKey: ['schedule'] })
    },
  })
}
