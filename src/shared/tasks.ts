import { roleAtLeast, type Role } from './domain.ts'
import type { IsoDate, Weekday } from './time.ts'

/**
 * Weekdays as the database stores them: a bit set where bit 0 is Sunday, so
 * 127 is every day. The weekday of a date never depends on where the
 * business starts its week, so changing the week start moves nothing.
 */
export type WeekdayMask = number

export const EVERY_DAY: WeekdayMask = 127

export function weekdayMask(weekdays: readonly number[]): WeekdayMask {
  return weekdays.reduce((mask, weekday) => mask | (1 << weekday), 0)
}

export function weekdaysOf(mask: WeekdayMask): Weekday[] {
  return ([0, 1, 2, 3, 4, 5, 6] as const).filter((weekday) => (mask >> weekday) & 1)
}

export function fallsOn(mask: WeekdayMask, weekday: Weekday): boolean {
  return ((mask >> weekday) & 1) === 1
}

/**
 * Who may tick a checklist item or complete a task at a location on a date.
 * A manager or an owner always may, on any day. Anyone else may on the day
 * itself and only where they have a published shift that day. Everyone else
 * sees the day read-only.
 */
export function mayWorkOn(actor: { role: Role; scheduledThere: boolean }, date: IsoDate, today: IsoDate): boolean {
  if (roleAtLeast(actor.role, 'manager')) return true
  return actor.scheduledThere && date === today
}

export interface Progress {
  done: number
  total: number
}

export function progressOf(items: ReadonlyArray<{ done: unknown }>): Progress {
  return { done: items.filter((item) => item.done).length, total: items.length }
}
