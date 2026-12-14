import type { PersonState } from '../../shared/domain.ts'

export type PersonEvent = 'invite' | 'sign_in' | 'remove'

const transitions: Record<PersonState, Partial<Record<PersonEvent, PersonState>>> = {
  invited: { sign_in: 'active', remove: 'removed' },
  active: { sign_in: 'active', remove: 'removed' },
  // Inviting a removed person again brings their old row back, with its history.
  removed: { invite: 'invited' },
}

/** The state a person moves to, or null when the event is not allowed from where they are. */
export function nextPersonState(current: PersonState, event: PersonEvent): PersonState | null {
  return transitions[current][event] ?? null
}
