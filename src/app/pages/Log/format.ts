import type { LogFieldView } from '../../../shared/api.ts'
import type { LogValue } from '../../../shared/log.ts'
import { formatTime, zonedParts } from '../../../shared/time.ts'

/** A stored moment as a time of day on the business clock, such as `9:05 AM`. */
export function formatClock(instant: string, timeZone: string): string {
  return formatTime(zonedParts(new Date(instant), timeZone).minutes)
}

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 })

export const formatNumber = (value: number) => numberFormat.format(value)

/** A value as text, read by the kind it was recorded under. */
export function formatLogValue(value: LogValue, timeZone: string): string {
  if (Array.isArray(value)) return value.map((instant) => formatClock(instant, timeZone)).join(', ')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return formatNumber(value)
  return value
}

/** What a number field accepts, in words, such as `From 0 to 100`. */
export function rangeHint(field: Pick<LogFieldView, 'min' | 'max'>): string | undefined {
  if (field.min !== null && field.max !== null) return `From ${formatNumber(field.min)} to ${formatNumber(field.max)}`
  if (field.min !== null) return `${formatNumber(field.min)} or more`
  if (field.max !== null) return `${formatNumber(field.max)} or less`
  return undefined
}
