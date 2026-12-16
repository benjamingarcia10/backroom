import { describe, expect, it } from 'vitest'
import {
  addMonths,
  formatMonth,
  monthStartOf,
  monthWeeks,
  addDays,
  daysBetween,
  elapsedMinutes,
  formatDate,
  formatDateRange,
  formatDuration,
  formatInstant,
  formatTime,
  formatTimeRangeShort,
  isIsoDate,
  isValidTimeZone,
  parseTimeInput,
  shiftInstants,
  spanMinutes,
  todayIn,
  toTimeInput,
  weekOf,
  weekStartOf,
  weekdayName,
  weekdayOf,
  weekdaysFrom,
  zonedInstant,
  zonedParts,
} from '../../src/shared/time.ts'

const CHICAGO = 'America/Chicago'
const SPRING_FORWARD = '2026-03-08'
const FALL_BACK = '2026-11-01'

describe('dates', () => {
  it('accepts real calendar dates only', () => {
    expect(isIsoDate('2026-02-28')).toBe(true)
    expect(isIsoDate('2028-02-29')).toBe(true)
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('2026-3-8')).toBe(false)
    expect(isIsoDate(20260308)).toBe(false)
  })

  it('adds days across months, years and daylight saving days', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays(SPRING_FORWARD, 1)).toBe('2026-03-09')
    expect(addDays(FALL_BACK, 1)).toBe('2026-11-02')
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2)
    expect(daysBetween('2026-11-02', '2026-10-31')).toBe(-2)
  })

  it('knows the weekday of a date', () => {
    expect(weekdayOf('2026-12-13')).toBe(0)
    expect(weekdayOf('2026-12-14')).toBe(1)
    expect(weekdayOf(SPRING_FORWARD)).toBe(0)
  })
})

describe('weeks', () => {
  it('starts the week on the configured day', () => {
    expect(weekStartOf('2026-12-16', 1)).toBe('2026-12-14')
    expect(weekStartOf('2026-12-16', 0)).toBe('2026-12-13')
    expect(weekStartOf('2026-12-16', 6)).toBe('2026-12-12')
    expect(weekStartOf('2026-12-14', 1)).toBe('2026-12-14')
    expect(weekStartOf('2026-12-13', 1)).toBe('2026-12-07')
  })

  it('gives seven days even in a week with a 23 or 25 hour day', () => {
    for (const date of [SPRING_FORWARD, FALL_BACK]) {
      const week = weekOf(date, 1)
      expect(week.days).toHaveLength(7)
      expect(new Set(week.days).size).toBe(7)
      expect(week.days).toContain(date)
      expect(week.days[0]).toBe(week.start)
      expect(week.days[6]).toBe(week.end)
      expect(weekdayOf(week.start)).toBe(1)
    }
    expect(weekOf(SPRING_FORWARD, 0).start).toBe(SPRING_FORWARD)
  })

  it('crosses a year boundary', () => {
    expect(weekOf('2027-01-01', 1)).toMatchObject({ start: '2026-12-28', end: '2027-01-03' })
  })

  it('lists weekdays from the week start', () => {
    expect(weekdaysFrom(1)).toEqual([1, 2, 3, 4, 5, 6, 0])
    expect(weekdaysFrom(0)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(weekdaysFrom(6)).toEqual([6, 0, 1, 2, 3, 4, 5])
  })
})

describe('the business clock', () => {
  it('reads the date and time a zone shows at an instant', () => {
    expect(zonedParts(new Date('2026-12-14T05:59:00Z'), CHICAGO)).toEqual({ date: '2026-12-13', minutes: 23 * 60 + 59 })
    expect(zonedParts(new Date('2026-12-14T06:00:00Z'), CHICAGO)).toEqual({ date: '2026-12-14', minutes: 0 })
    expect(zonedParts(new Date('2026-12-14T06:00:00Z'), 'Pacific/Auckland')).toEqual({ date: '2026-12-14', minutes: 19 * 60 })
    expect(zonedParts(new Date('2026-06-01T12:00:00Z'), 'Asia/Kolkata')).toEqual({ date: '2026-06-01', minutes: 17 * 60 + 30 })
  })

  it('takes today from the business zone, not from UTC', () => {
    const lateEvening = new Date('2026-12-14T03:00:00Z')
    expect(todayIn(CHICAGO, lateEvening)).toBe('2026-12-13')
    expect(todayIn('UTC', lateEvening)).toBe('2026-12-14')
    expect(todayIn('Asia/Tokyo', lateEvening)).toBe('2026-12-14')
  })

  it('turns a date and a time of day into an instant', () => {
    expect(zonedInstant('2026-12-14', 9 * 60, CHICAGO).toISOString()).toBe('2026-12-14T15:00:00.000Z')
    expect(zonedInstant('2026-07-14', 9 * 60, CHICAGO).toISOString()).toBe('2026-07-14T14:00:00.000Z')
    expect(zonedInstant('2026-07-14', 9 * 60, 'UTC').toISOString()).toBe('2026-07-14T09:00:00.000Z')
    expect(zonedInstant('2026-06-01', 17 * 60 + 30, 'Asia/Kolkata').toISOString()).toBe('2026-06-01T12:00:00.000Z')
  })

  it('round-trips every hour of both daylight saving days that exists once', () => {
    for (const date of [SPRING_FORWARD, FALL_BACK]) {
      for (let minutes = 0; minutes < 1440; minutes += 30) {
        const skipped = date === SPRING_FORWARD && minutes >= 120 && minutes < 180
        if (skipped) continue
        expect(zonedParts(zonedInstant(date, minutes, CHICAGO), CHICAGO), `${date} ${minutes}`).toEqual({ date, minutes })
      }
    }
  })

  it('moves a time in the skipped hour forward by that hour', () => {
    const instant = zonedInstant(SPRING_FORWARD, 2 * 60 + 30, CHICAGO)
    expect(instant.toISOString()).toBe('2026-03-08T08:30:00.000Z')
    expect(zonedParts(instant, CHICAGO)).toEqual({ date: SPRING_FORWARD, minutes: 3 * 60 + 30 })
  })

  it('takes the first of the two times in the repeated hour', () => {
    expect(zonedInstant(FALL_BACK, 60 + 30, CHICAGO).toISOString()).toBe('2026-11-01T06:30:00.000Z')
    expect(zonedInstant(FALL_BACK, 2 * 60, CHICAGO).toISOString()).toBe('2026-11-01T08:00:00.000Z')
  })

  it('handles a zone whose change falls at midnight', () => {
    // Clocks in Santiago go from 23:59 on 5 September 2026 straight to 01:00 on the 6th.
    const instant = zonedInstant('2026-09-06', 30, 'America/Santiago')
    expect(zonedParts(instant, 'America/Santiago')).toEqual({ date: '2026-09-06', minutes: 90 })
  })

  it('rejects a zone the runtime does not know', () => {
    expect(isValidTimeZone(CHICAGO)).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Mars/Olympus')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
    expect(isValidTimeZone(null)).toBe(false)
  })
})

describe('shifts', () => {
  it('measures a shift on the clock, through midnight too', () => {
    expect(spanMinutes(9 * 60, 17 * 60)).toBe(480)
    expect(spanMinutes(22 * 60, 2 * 60)).toBe(240)
    expect(spanMinutes(8 * 60, 8 * 60)).toBe(1440)
  })

  it('ends an overnight shift on the next date', () => {
    const range = shiftInstants('2026-12-31', 22 * 60, 2 * 60, CHICAGO)
    expect(range.start.toISOString()).toBe('2027-01-01T04:00:00.000Z')
    expect(range.end.toISOString()).toBe('2027-01-01T08:00:00.000Z')
  })

  it('counts the hour lost or gained when a shift crosses a daylight saving change', () => {
    expect(elapsedMinutes('2026-03-07', 22 * 60, 6 * 60, CHICAGO)).toBe(7 * 60)
    expect(elapsedMinutes('2026-10-31', 22 * 60, 6 * 60, CHICAGO)).toBe(9 * 60)
    expect(elapsedMinutes('2026-07-10', 22 * 60, 6 * 60, CHICAGO)).toBe(8 * 60)
    expect(elapsedMinutes(SPRING_FORWARD, 9 * 60, 17 * 60, CHICAGO)).toBe(8 * 60)
  })
})

describe('time inputs', () => {
  it('reads and writes the value of a time input', () => {
    expect(parseTimeInput('09:30')).toBe(570)
    expect(parseTimeInput('00:00')).toBe(0)
    expect(parseTimeInput('23:59')).toBe(1439)
    expect(parseTimeInput('9:05:00')).toBe(545)
    expect(parseTimeInput('24:00')).toBeNull()
    expect(parseTimeInput('12:60')).toBeNull()
    expect(parseTimeInput('')).toBeNull()
    expect(toTimeInput(570)).toBe('09:30')
    expect(toTimeInput(0)).toBe('00:00')
    expect(toTimeInput(1439)).toBe('23:59')
  })
})

describe('display', () => {
  it('formats times, dates and lengths for people', () => {
    expect(formatTime(570, 'en-US').replace(/\s/g, ' ')).toBe('9:30 AM')
    expect(formatTime(0, 'en-US').replace(/\s/g, ' ')).toBe('12:00 AM')
    expect(formatTime(17 * 60, 'en-GB')).toBe('17:00')
    expect(formatDate(SPRING_FORWARD, 'full', 'en-US')).toBe('Sunday, March 8')
    expect(formatDate('2026-12-14', 'medium', 'en-US')).toBe('Mon, Dec 14')
    expect(formatDate('2026-12-14', 'dated', 'en-US')).toBe('December 14, 2026')
    expect(formatDateRange({ start: '2026-12-14', end: '2026-12-20' }, 'short', 'en-US')).toMatch(/^Dec 14\s*–\s*20$/)
    expect(formatDuration(450)).toBe('7 h 30 min')
    expect(formatDuration(480)).toBe('8 h')
    expect(formatDuration(45)).toBe('45 min')
  })

  it('shows a timestamp on the business clock', () => {
    expect(formatInstant('2026-12-14T03:15:00Z', CHICAGO, 'en-US').replace(/\s/g, ' ')).toBe('Dec 13, 9:15 PM')
  })

  it('names weekdays by their number', () => {
    expect(weekdayName(0, 'long', 'en-US')).toBe('Sunday')
    expect(weekdayName(1, 'short', 'en-US')).toBe('Mon')
    expect(weekdayName(6, 'long', 'en-US')).toBe('Saturday')
  })
})

describe('formatTimeRangeShort', () => {
  it('drops the minutes of a whole hour where the clock says AM and PM', () => {
    expect(formatTimeRangeShort(540, 1020, 'en-US')).toBe('9 AM – 5 PM')
    expect(formatTimeRangeShort(540, 810, 'en-US')).toBe('9 AM – 1:30 PM')
    expect(formatTimeRangeShort(1080, 60, 'en-US')).toBe('6 PM – 1 AM')
    expect(formatTimeRangeShort(0, 720, 'en-US')).toBe('12 AM – 12 PM')
  })

  it('keeps the minutes on a 24-hour clock, where a bare hour would not read as a time', () => {
    expect(formatTimeRangeShort(540, 1020, 'de-DE')).toBe('9:00 – 17:00')
  })
})

describe('elapsedMinutes on steady days', () => {
  it('agrees with the real instants for every night of a year, in zones that change their clocks', () => {
    for (const timeZone of ['America/Chicago', 'Europe/London', 'Australia/Lord_Howe', 'America/Santiago', 'Pacific/Kiritimati']) {
      for (let day = 0; day < 366; day++) {
        const date = addDays('2031-01-01', day)
        const range = shiftInstants(date, 22 * 60, 6 * 60, timeZone)
        const real = Math.round((range.end.getTime() - range.start.getTime()) / 60_000)
        expect(elapsedMinutes(date, 22 * 60, 6 * 60, timeZone), `${timeZone} ${date}`).toBe(real)
      }
    }
  })
})

describe('months', () => {
  it('steps from month to month across the year end, from any day', () => {
    expect(monthStartOf('2026-12-15')).toBe('2026-12-01')
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-01')
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-01')
    expect(addMonths('2027-01-01', -13)).toBe('2025-12-01')
  })

  it('lays a month out in whole weeks that start on the business week start', () => {
    // December 2026 starts on a Tuesday and ends on a Thursday.
    const monday = monthWeeks('2026-12-15', 1)
    expect(monday[0]?.[0]).toBe('2026-11-30')
    expect(monday.at(-1)?.at(-1)).toBe('2027-01-03')
    expect(monday.every((week) => week.length === 7)).toBe(true)
    expect(monday).toHaveLength(5)
    const sunday = monthWeeks('2026-12-01', 0)
    expect(sunday[0]?.[0]).toBe('2026-11-29')
    expect(sunday.at(-1)?.at(-1)).toBe('2027-01-02')
    // February 2026 starts on a Sunday and fits four Sunday weeks exactly.
    expect(monthWeeks('2026-02-10', 0)).toHaveLength(4)
  })

  it('names a month for display', () => {
    expect(formatMonth('2026-12-15', 'en-US')).toBe('December 2026')
  })
})
