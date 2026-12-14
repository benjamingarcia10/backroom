import type { WeekState } from '../../shared/domain.ts'
import { weekStartOf, type IsoDate } from '../../shared/time.ts'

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

/**
 * The id of one location's week. It is derived, so the first shift of a week
 * can create the week in the same batch, and two requests at once write one row.
 */
export function weekIdOf(locationId: string, weekStart: IsoDate): string {
  return `${locationId}_${weekStart}`
}

export function isWeekStart(date: IsoDate, weekStart: number): boolean {
  return weekStartOf(date, weekStart) === date
}
