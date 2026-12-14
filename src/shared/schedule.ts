/**
 * What a shift is worth and where it sits, for the Worker and the pages
 * alike. Hours are never stored. Every total in the app comes from
 * `shiftMinutes`, so the schedule, "my shifts" and the hours report agree.
 */
import { addDays, daysBetween, elapsedMinutes, spanMinutes, MINUTES_PER_DAY, type IsoDate, type Minutes } from './time.ts'

export interface ShiftTimes {
  date: IsoDate
  starts: Minutes
  ends: Minutes
}

/**
 * Minutes worked in one shift. It is the time that really passes, so a shift
 * over a daylight saving night counts the hour the clocks add or remove.
 */
export function shiftMinutes(shift: ShiftTimes, timeZone: string): number {
  return elapsedMinutes(shift.date, shift.starts, shift.ends, timeZone)
}

export function totalMinutes(shifts: readonly ShiftTimes[], timeZone: string): number {
  let total = 0
  for (const shift of shifts) total += shiftMinutes(shift, timeZone)
  return total
}

/** Hours as a decimal with two places, the way payroll enters them. The page and the CSV both show this. */
export function decimalHours(minutes: number): string {
  return (minutes / 60).toFixed(2)
}

function minutesBy<Shift extends ShiftTimes>(shifts: readonly Shift[], timeZone: string, key: (shift: Shift) => string) {
  const totals = new Map<string, number>()
  for (const shift of shifts) totals.set(key(shift), (totals.get(key(shift)) ?? 0) + shiftMinutes(shift, timeZone))
  return totals
}

export function minutesByPerson<Shift extends ShiftTimes & { personId: string }>(shifts: readonly Shift[], timeZone: string) {
  return minutesBy(shifts, timeZone, (shift) => shift.personId)
}

/** A shift counts toward the day it starts on, also when it ends after midnight. */
export function minutesByDay(shifts: readonly ShiftTimes[], timeZone: string) {
  return minutesBy(shifts, timeZone, (shift) => shift.date)
}

/** True when two shifts share any time on the clock. Shifts that only touch do not overlap. */
export function shiftsOverlap(a: ShiftTimes, b: ShiftTimes): boolean {
  const aStart = a.starts
  const bStart = daysBetween(a.date, b.date) * MINUTES_PER_DAY + b.starts
  return aStart < bStart + spanMinutes(b.starts, b.ends) && bStart < aStart + spanMinutes(a.starts, a.ends)
}

/** The days on which another shift could overlap one that starts on `date`. */
export function overlapWindow(date: IsoDate): { from: IsoDate; to: IsoDate } {
  return { from: addDays(date, -1), to: addDays(date, 1) }
}

export interface PlacedSpecialDay {
  date: IsoDate
  /** Null when the day applies to every location. */
  locationId: string | null
  label: string
  /** Both null on a closed day. */
  opens: Minutes | null
  closes: Minutes | null
}

/** The special day that applies to one location on one date. Its own entry wins over the one for every location. */
export function specialDayFor<Day extends PlacedSpecialDay>(date: IsoDate, locationId: string, days: readonly Day[]): Day | null {
  return (
    days.find((day) => day.date === date && day.locationId === locationId) ??
    days.find((day) => day.date === date && day.locationId === null) ??
    null
  )
}

export function isClosure(day: Pick<PlacedSpecialDay, 'opens' | 'closes'>): boolean {
  return day.opens === null || day.closes === null
}

/**
 * The id of one location's week. It is derived, so the first shift of a week
 * can create the week in the same batch, and two requests at once write one row.
 */
export function weekIdOf(locationId: string, weekStart: IsoDate): string {
  return `${locationId}_${weekStart}`
}
