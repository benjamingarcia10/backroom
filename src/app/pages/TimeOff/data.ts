import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MyTimeOffResponse, TeamTimeOffResponse, TimeOffSaved } from '../../../shared/api.ts'
import type { TimeOffRequestInput } from '../../../shared/schemas.ts'
import { api } from '../../lib/api.ts'

const TIME_OFF = 'time-off'
const mineKey = [TIME_OFF, 'mine'] as const
const teamKey = [TIME_OFF, 'team'] as const

export function useMyTimeOff() {
  return useQuery({ queryKey: mineKey, queryFn: () => api<MyTimeOffResponse>('/timeoff/mine') })
}

/** Requests waiting for an answer and approved time off to come. Managers only, so pass false for staff. */
export function useTeamTimeOff(enabled = true) {
  return useQuery({ queryKey: teamKey, queryFn: () => api<TeamTimeOffResponse>('/timeoff/team'), enabled })
}

/**
 * How many requests wait for an answer, or 0 for staff and while loading.
 * This is the number for a badge on the Time off entry of the navigation,
 * once `NavEntry` has a field for one.
 */
export function usePendingTimeOffCount(manages: boolean): number {
  return useTeamTimeOff(manages).data?.pending.length ?? 0
}

export type Decision = 'approve' | 'decline' | 'cancel'

/** Asking for time off and answering a request. Either one can change what the schedule shows, so it is read again too. */
export function useTimeOffMutations() {
  const queryClient = useQueryClient()
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: [TIME_OFF] })
    void queryClient.invalidateQueries({ queryKey: ['schedule'] })
  }
  const request = useMutation({
    mutationFn: (input: TimeOffRequestInput) => api<TimeOffSaved>('/timeoff', { method: 'POST', body: input }),
    onSettled: refresh,
  })
  const decide = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: Decision; note?: string }) =>
      api<TimeOffSaved>(`/timeoff/${id}/${decision}`, { method: 'POST', body: decision === 'cancel' ? undefined : { note } }),
    onSettled: refresh,
  })
  return { request, decide }
}
