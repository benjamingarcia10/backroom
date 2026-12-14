import type { WeekState } from '../../shared/domain.ts'
import { weekStartOf, type IsoDate } from '../../shared/time.ts'

export { weekIdOf } from '../../shared/schedule.ts'

export type WeekEvent = 'publish'

const transitions: Record<WeekState, Partial<Record<WeekEvent, WeekState>>> = {
  draft: { publish: 'published' },
  // Publishing again is not an error. There is no transition left to make, so the caller writes nothing.
  published: {},
}

/** The state a week moves to, or null when the event changes nothing from where it is. */
export function nextWeekState(current: WeekState, event: WeekEvent): WeekState | null {
  return transitions[current][event] ?? null
}

export function isWeekStart(date: IsoDate, weekStart: number): boolean {
  return weekStartOf(date, weekStart) === date
}
