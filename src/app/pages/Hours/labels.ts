import type { HoursShift } from '../../../shared/api.ts'
import { endsNextDay, formatTimeRange } from '../../../shared/time.ts'

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

export function shiftTimes(shift: HoursShift): string {
  return `${formatTimeRange(shift.starts, shift.ends)}${endsNextDay(shift.starts, shift.ends) ? ' (next day)' : ''}`
}
