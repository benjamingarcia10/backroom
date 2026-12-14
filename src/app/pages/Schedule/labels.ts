import type { ScheduleSpecialDay, ShiftSummary } from '../../../shared/api.ts'
import { isClosure, shiftMinutes } from '../../../shared/schedule.ts'
import { endsNextDay, formatDate, formatDuration, formatTimeRange, type IsoDate } from '../../../shared/time.ts'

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

export interface CellRef {
  personId: string
  date: IsoDate
}
