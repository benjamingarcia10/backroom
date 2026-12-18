/**
 * Dates and times, the way every table stores them.
 *
 * - A date is an ISO string, `2026-03-08`, read in the business time zone.
 * - A time of day is minutes from midnight, 0 to 1439.
 * - A shift that ends after midnight has an end at or below its start.
 * - Only a timestamp, such as "ticked at", is a UTC instant.
 *
 * Date arithmetic here never touches a time zone, so a daylight saving change
 * cannot move a date. A time zone enters only where a date meets an instant:
 * `todayIn`, `zonedParts` and `zonedInstant`.
 */

export type IsoDate = string
export type Minutes = number
/** 0 is Sunday, as in `Date.prototype.getDay`. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export const MINUTES_PER_DAY = 1440
const MS_PER_MINUTE = 60_000
const MS_PER_DAY = 86_400_000

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function utcMs(date: IsoDate): number {
  const match = ISO_DATE.exec(date)
  if (!match) throw new RangeError(`Not an ISO date: ${date}`)
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

function fromUtcMs(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10)
}

/** True for a real calendar date written as YYYY-MM-DD. `2026-02-30` is not one. */
export function isIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false
  const ms = utcMs(value)
  return !Number.isNaN(ms) && fromUtcMs(ms) === value
}

export function isMinutes(value: unknown): value is Minutes {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MINUTES_PER_DAY
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromUtcMs(utcMs(date) + days * MS_PER_DAY)
}

/** Whole days from `from` to `to`. Negative when `to` is earlier. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((utcMs(to) - utcMs(from)) / MS_PER_DAY)
}

export function weekdayOf(date: IsoDate): Weekday {
  return new Date(utcMs(date)).getUTCDay() as Weekday
}

/** The seven weekdays in display order for a business whose week starts on `weekStart`. */
export function weekdaysFrom(weekStart: number): Weekday[] {
  return Array.from({ length: 7 }, (_, index) => ((weekStart + index) % 7) as Weekday)
}

/** The first day of the week that holds `date`. */
export function weekStartOf(date: IsoDate, weekStart: number): IsoDate {
  return addDays(date, -((weekdayOf(date) - weekStart + 7) % 7))
}

/** The first day of the month that holds `date`. */
export function monthStartOf(date: IsoDate): IsoDate {
  return `${date.slice(0, 8)}01`
}

/** The first day of the month `months` after the one that holds `date`. Negative goes back. */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const start = new Date(utcMs(monthStartOf(date)))
  return fromUtcMs(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1))
}

/** The whole weeks a month calendar shows: from the week holding the 1st to the week holding the last day. */
export function monthWeeks(date: IsoDate, weekStart: number): IsoDate[][] {
  const first = weekStartOf(monthStartOf(date), weekStart)
  const last = weekStartOf(addDays(addMonths(date, 1), -1), weekStart)
  return Array.from({ length: daysBetween(first, last) / 7 + 1 }, (_, week) =>
    Array.from({ length: 7 }, (_day, day) => addDays(first, week * 7 + day)),
  )
}

export interface DateRange {
  /** First day, inclusive. */
  start: IsoDate
  /** Last day, inclusive. */
  end: IsoDate
}

export interface Week extends DateRange {
  days: IsoDate[]
}

export function weekOf(date: IsoDate, weekStart: number): Week {
  const start = weekStartOf(date, weekStart)
  const days = Array.from({ length: 7 }, (_, index) => addDays(start, index))
  return { start, end: addDays(start, 6), days }
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone === '') return false
  try {
    partsFormatter(timeZone)
    return true
  } catch {
    return false
  }
}

// Building a formatter costs far more than using one, and a request may ask for dozens of dates.
const partsFormatters = new Map<string, Intl.DateTimeFormat>()

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
    partsFormatters.set(timeZone, formatter)
  }
  return formatter
}

export interface ZonedParts {
  date: IsoDate
  minutes: Minutes
}

/** The date and the time of day that a clock in `timeZone` shows at `instant`. */
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts: Record<string, string> = {}
  for (const part of partsFormatter(timeZone).formatToParts(instant)) parts[part.type] = part.value
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  }
}

export function todayIn(timeZone: string, now: Date = new Date()): IsoDate {
  return zonedParts(now, timeZone).date
}

function offsetMs(instantMs: number, timeZone: string): number {
  const wholeMinute = Math.floor(instantMs / MS_PER_MINUTE) * MS_PER_MINUTE
  const { date, minutes } = zonedParts(new Date(wholeMinute), timeZone)
  return utcMs(date) + minutes * MS_PER_MINUTE - wholeMinute
}

/**
 * The instant at which a clock in `timeZone` shows `minutes` on `date`.
 *
 * Two days a year have a time that is not one instant. When clocks go back,
 * an hour happens twice, and this returns the first of the two. When clocks
 * go forward, an hour never happens, and this returns the instant that many
 * minutes after the hour before it, which the clock shows as an hour later.
 */
export function zonedInstant(date: IsoDate, minutes: Minutes, timeZone: string): Date {
  const wall = utcMs(date) + minutes * MS_PER_MINUTE
  const before = wall - offsetMs(wall - MS_PER_DAY, timeZone)
  const after = wall - offsetMs(wall + MS_PER_DAY, timeZone)
  if (before === after) return new Date(before)
  const shows = (candidate: number) => candidate + offsetMs(candidate, timeZone) === wall
  const real = [before, after].filter(shows)
  return new Date(real.length > 0 ? Math.min(...real) : before)
}

/** Minutes on the clock from `start` to `end`. An end at or below the start is on the next day. */
export function spanMinutes(start: Minutes, end: Minutes): number {
  return end > start ? end - start : end + MINUTES_PER_DAY - start
}

export function endsNextDay(start: Minutes, end: Minutes): boolean {
  return end <= start
}

export interface InstantRange {
  start: Date
  end: Date
}

/** The real start and end of a shift, for a calendar event or for hours actually worked. */
export function shiftInstants(date: IsoDate, start: Minutes, end: Minutes, timeZone: string): InstantRange {
  const endDate = endsNextDay(start, end) ? addDays(date, 1) : date
  return { start: zonedInstant(date, start, timeZone), end: zonedInstant(endDate, end, timeZone) }
}

const steadyDays = new Map<string, boolean>()

/**
 * True when the clocks keep one offset from the day before `date` to three
 * days after it, a span that holds any shift starting on `date` in any zone.
 * Most days are steady, and knowing it saves the hours report several clock
 * lookups per shift. No zone changes its offset twice within four days.
 */
function steadyAround(date: IsoDate, timeZone: string): boolean {
  const key = `${timeZone}|${date}`
  let steady = steadyDays.get(key)
  if (steady === undefined) {
    steady = offsetMs(utcMs(addDays(date, -1)), timeZone) === offsetMs(utcMs(addDays(date, 3)), timeZone)
    steadyDays.set(key, steady)
  }
  return steady
}

/**
 * Minutes that really pass during a shift. It differs from `spanMinutes` only
 * for a shift that crosses a daylight saving change, which is an hour shorter
 * or longer than its clock times suggest.
 */
export function elapsedMinutes(date: IsoDate, start: Minutes, end: Minutes, timeZone: string): number {
  if (steadyAround(date, timeZone)) return spanMinutes(start, end)
  const range = shiftInstants(date, start, end, timeZone)
  return Math.round((range.end.getTime() - range.start.getTime()) / MS_PER_MINUTE)
}

/** `09:30` from an `<input type="time">`, as minutes. Null when it is not a time. */
export function parseTimeInput(value: string): Minutes | null {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value)
  if (!match) return null
  const minutes = Number(match[1]) * 60 + Number(match[2])
  return Number(match[2]) < 60 && isMinutes(minutes) ? minutes : null
}

/** Minutes as the `HH:MM` an `<input type="time">` takes. */
export function toTimeInput(minutes: Minutes): string {
  const hours = Math.floor(minutes / 60)
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

const displayFormatters = new Map<string, Intl.DateTimeFormat>()

function displayFormatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ''}|${JSON.stringify(options)}`
  let formatter = displayFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    displayFormatters.set(key, formatter)
  }
  return formatter
}

/** A time of day for display, such as `9:00 AM` or `09:00`, in the reader's own convention. */
export function formatTime(minutes: Minutes, locale?: string): string {
  return displayFormatter(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(
    new Date(minutes * MS_PER_MINUTE),
  )
}

export function formatTimeRange(start: Minutes, end: Minutes, locale?: string): string {
  return `${formatTime(start, locale)} – ${formatTime(end, locale)}`
}

/** A time of day with a whole hour's minutes left out, such as `9 AM`, for places too narrow for `9:00 AM`. */
function formatTimeShort(minutes: Minutes, locale?: string): string {
  const parts = displayFormatter(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).formatToParts(
    new Date(minutes * MS_PER_MINUTE),
  )
  const wholeHour = parts.some((part) => part.type === 'minute' && part.value === '00')
  if (!wholeHour || !parts.some((part) => part.type === 'dayPeriod')) return parts.map((part) => part.value).join('')
  const minuteAt = parts.findIndex((part) => part.type === 'minute')
  // The separator before the minutes goes with them.
  return parts
    .filter((_, index) => index !== minuteAt && index !== minuteAt - 1)
    .map((part) => part.value)
    .join('')
}

/** A time range for a tight space, such as `9 AM – 1:30 PM`. Say the full times wherever there is room. */
export function formatTimeRangeShort(start: Minutes, end: Minutes, locale?: string): string {
  return `${formatTimeShort(start, locale)} – ${formatTimeShort(end, locale)}`
}

const DATE_STYLES = {
  /** Sunday, March 8 */
  full: { weekday: 'long', month: 'long', day: 'numeric' },
  /** Sun, Mar 8 */
  medium: { weekday: 'short', month: 'short', day: 'numeric' },
  /** Mar 8 */
  short: { month: 'short', day: 'numeric' },
  /** March 8, 2026 */
  dated: { month: 'long', day: 'numeric', year: 'numeric' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>

export type DateStyle = keyof typeof DATE_STYLES

/**
 * A stored date for display. The date already is the business's own day, so
 * the reader's time zone plays no part and the same day shows everywhere.
 */
export function formatDate(date: IsoDate, style: DateStyle = 'medium', locale?: string): string {
  return displayFormatter(locale, { ...DATE_STYLES[style], timeZone: 'UTC' }).format(new Date(utcMs(date)))
}

export function formatDateRange(range: DateRange, style: DateStyle = 'short', locale?: string): string {
  return displayFormatter(locale, { ...DATE_STYLES[style], timeZone: 'UTC' }).formatRange(
    new Date(utcMs(range.start)),
    new Date(utcMs(range.end)),
  )
}

/** A timestamp for display on the business's clock, such as `Mar 8, 2:15 PM`. */
export function formatInstant(instant: Date | string, timeZone: string, locale?: string): string {
  return displayFormatter(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(typeof instant === 'string' ? new Date(instant) : instant)
}

/** A month for display, such as `December 2026`. */
export function formatMonth(date: IsoDate, locale?: string): string {
  return displayFormatter(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(utcMs(monthStartOf(date))))
}

export function weekdayName(weekday: number, width: 'long' | 'short' = 'long', locale?: string): string {
  // 1970-01-04 was a Sunday.
  return displayFormatter(locale, { weekday: width, timeZone: 'UTC' }).format(new Date((3 + weekday) * MS_PER_DAY))
}

/** "Every day", "Mon to Fri", or the days by name, in the business's week order. */
export function weekdaysSummary(weekdays: number[], weekStart: number): string {
  if (weekdays.length === 7) return 'Every day'
  const order = weekdaysFrom(weekStart).filter((day) => weekdays.includes(day))
  const first = order[0] ?? 0
  const last = order.at(-1) ?? 0
  const week = weekdaysFrom(weekStart)
  const unbroken = order.length > 2 && week.indexOf(last) - week.indexOf(first) === order.length - 1
  if (unbroken) return `${weekdayName(first, 'short')} to ${weekdayName(last, 'short')}`
  return order.map((day) => weekdayName(day, 'short')).join(', ')
}

/** A length of time for display, such as `7 h 30 min`. */
export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}
