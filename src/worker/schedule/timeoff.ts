import type { TimeOffState } from '../../shared/domain.ts'

export type TimeOffEvent = 'approve' | 'decline' | 'cancel'

const transitions: Record<TimeOffState, Partial<Record<TimeOffEvent, TimeOffState>>> = {
  requested: { approve: 'approved', decline: 'declined', cancel: 'cancelled' },
  // Plans change after a yes, so approved days can still be given back.
  approved: { cancel: 'cancelled' },
  declined: {},
  cancelled: {},
}

/** The state a request moves to, or null when the event is not allowed from where it is. */
export function nextTimeOffState(current: TimeOffState, event: TimeOffEvent): TimeOffState | null {
  return transitions[current][event] ?? null
}
