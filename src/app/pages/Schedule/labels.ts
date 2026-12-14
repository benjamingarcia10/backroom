import type { ScheduleSpecialDay, ScheduleWeekResponse, ShiftSummary } from '../../../shared/api.ts'
import { conflictReason, type Conflict } from '../../../shared/conflicts.ts'
import { isClosure, shiftMinutes } from '../../../shared/schedule.ts'
import { endsNextDay, formatDate, formatDuration, formatTimeRange, formatTimeRangeShort, weekdayOf, type IsoDate } from '../../../shared/time.ts'

export function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?'
}

/** Hours for a total, where "0 h" reads better than "0 min". */
export function formatHours(minutes: number): string {
  return minutes === 0 ? '0 h' : formatDuration(minutes)
}

/** Everything a shift says, in one sentence, for someone who cannot see where its cell sits. */
export function shiftLabel(shift: ShiftSummary, personName: string, timeZone: string): string {
  const parts = [
    personName,
    formatDate(shift.date, 'full'),
    formatTimeRange(shift.starts, shift.ends),
    formatDuration(shiftMinutes(shift, timeZone)),
  ]
  if (endsNextDay(shift.starts, shift.ends)) parts.push('ends the next day')
  if (shift.note) parts.push(`note: ${shift.note}`)
  return parts.join(', ')
}

export function specialDayText(day: ScheduleSpecialDay): string {
  return isClosure(day) ? `${day.label}, closed` : `${day.label}, ${formatTimeRange(day.opens ?? 0, day.closes ?? 0)}`
}

/** Each conflict as a sentence that names the person. */
export function reasonsFor(conflicts: readonly Conflict[], week: Pick<ScheduleWeekResponse, 'people'>): string[] {
  const names = new Map(week.people.map((person) => [person.id, person.displayName]))
  return conflicts.map((conflict) => conflictReason(conflict, names.get(conflict.personId) ?? 'This person'))
}

/** The reasons each shift of the week is in conflict, by shift id. A shift with none has no entry. */
export function reasonsByShift(week: ScheduleWeekResponse): Map<string, string[]> {
  const reasons = new Map<string, string[]>()
  for (const conflict of week.conflicts) {
    reasons.set(conflict.shiftId, [...(reasons.get(conflict.shiftId) ?? []), ...reasonsFor([conflict], week)])
  }
  return reasons
}

/** A shift's sentence, with what is wrong with it when something is. */
export function withReasons(label: string, reasons: readonly string[]): string {
  return reasons.length === 0 ? label : `${label}. Conflict: ${reasons.join(' ')}`
}

/** Why a person should not be given a shift on a day, in a few words, or null when nothing stands in the way. */
export function dayNote(week: Pick<ScheduleWeekResponse, 'timeOff' | 'availability'>, personId: string, date: IsoDate): { kind: 'time_off' | 'availability'; text: string } | null {
  if (week.timeOff.some((off) => off.personId === personId && off.firstDay <= date && date <= off.lastDay)) return { kind: 'time_off', text: 'Time off' }
  const rule = week.availability.find((entry) => entry.personId === personId && entry.weekday === weekdayOf(date))
  if (!rule) return null
  return { kind: 'availability', text: rule.kind === 'unavailable' ? 'Unavailable' : `${formatTimeRangeShort(rule.starts ?? 0, rule.ends ?? 0)} only` }
}

export interface CellRef {
  personId: string
  date: IsoDate
}
