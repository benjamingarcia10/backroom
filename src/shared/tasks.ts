import type { Weekday } from './time.ts'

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

export interface Progress {
  done: number
  total: number
}

export function progressOf(items: ReadonlyArray<{ done: unknown }>): Progress {
  return { done: items.filter((item) => item.done).length, total: items.length }
}
