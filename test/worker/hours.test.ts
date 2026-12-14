import { describe, expect, it } from 'vitest'
import { minutesByDay, minutesByPerson, shiftMinutes, shiftsOverlap, specialDayFor, totalMinutes } from '../../src/shared/schedule.ts'
import { shiftSchema } from '../../src/shared/schemas.ts'

const CHICAGO = 'America/Chicago'
const hour = (h: number, m = 0) => h * 60 + m
const shift = (date: string, starts: number, ends: number, personId = 'a') => ({ personId, date, starts, ends })

describe('shiftMinutes', () => {
  it('counts whole hours', () => {
    expect(shiftMinutes(shift('2026-06-01', hour(9), hour(17)), CHICAGO)).toBe(480)
  })

  it('counts quarter hours exactly', () => {
    expect(shiftMinutes(shift('2026-06-01', hour(9, 15), hour(17)), CHICAGO)).toBe(465)
    expect(shiftMinutes(shift('2026-06-01', hour(8, 45), hour(13, 30)), CHICAGO)).toBe(285)
    expect(shiftMinutes(shift('2026-06-01', hour(9), hour(9, 15)), CHICAGO)).toBe(15)
  })

  it('counts a shift that ends after midnight on the day it starts', () => {
    expect(shiftMinutes(shift('2026-06-01', hour(18), hour(1)), CHICAGO)).toBe(420)
    expect(shiftMinutes(shift('2026-06-30', hour(22), hour(6, 30)), CHICAGO)).toBe(510)
  })

  it('counts the hour that a daylight saving night adds or removes', () => {
    expect(shiftMinutes(shift('2026-03-07', hour(22), hour(6)), CHICAGO)).toBe(420)
    expect(shiftMinutes(shift('2026-10-31', hour(22), hour(6)), CHICAGO)).toBe(540)
  })
})

describe('a shift of zero length', () => {
  const fields = { locationId: 'loc', personId: 'a', date: '2026-06-01', starts: hour(9), ends: hour(9) }

  it('is refused, with the message on the end time', () => {
    const result = shiftSchema.safeParse(fields)
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['ends'])
  })

  it('is not what one minute past the start means', () => {
    expect(shiftSchema.safeParse({ ...fields, ends: hour(9, 1) }).success).toBe(true)
  })
})

describe('totals', () => {
  const shifts = [
    shift('2026-06-01', hour(9), hour(17), 'a'),
    shift('2026-06-01', hour(12), hour(16, 30), 'b'),
    shift('2026-06-02', hour(18), hour(1), 'a'),
  ]

  it('add up per person, per day and overall', () => {
    expect(Object.fromEntries(minutesByPerson(shifts, CHICAGO))).toEqual({ a: 900, b: 270 })
    expect(Object.fromEntries(minutesByDay(shifts, CHICAGO))).toEqual({ '2026-06-01': 750, '2026-06-02': 420 })
    expect(totalMinutes(shifts, CHICAGO)).toBe(1170)
    expect(totalMinutes([], CHICAGO)).toBe(0)
  })
})

describe('shiftsOverlap', () => {
  it('is true when two shifts share any time, also across midnight', () => {
    expect(shiftsOverlap(shift('2026-06-01', hour(9), hour(17)), shift('2026-06-01', hour(16), hour(20)))).toBe(true)
    expect(shiftsOverlap(shift('2026-06-01', hour(18), hour(1)), shift('2026-06-02', hour(0, 30), hour(8)))).toBe(true)
    expect(shiftsOverlap(shift('2026-06-02', hour(0, 30), hour(8)), shift('2026-06-01', hour(18), hour(1)))).toBe(true)
  })

  it('is false for shifts that only touch, or sit on different days', () => {
    expect(shiftsOverlap(shift('2026-06-01', hour(9), hour(13)), shift('2026-06-01', hour(13), hour(17)))).toBe(false)
    expect(shiftsOverlap(shift('2026-06-01', hour(18), hour(1)), shift('2026-06-02', hour(1), hour(8)))).toBe(false)
    expect(shiftsOverlap(shift('2026-06-01', hour(9), hour(17)), shift('2026-06-03', hour(9), hour(17)))).toBe(false)
  })
})

describe('specialDayFor', () => {
  const everywhere = { date: '2026-12-25', locationId: null, label: 'Closed for the holiday', opens: null, closes: null }
  const here = { date: '2026-12-25', locationId: 'here', label: 'Short day', opens: hour(10), closes: hour(14) }

  it("prefers the location's own entry over the one for every location", () => {
    expect(specialDayFor('2026-12-25', 'here', [everywhere, here])?.label).toBe('Short day')
    expect(specialDayFor('2026-12-25', 'there', [everywhere, here])?.label).toBe('Closed for the holiday')
    expect(specialDayFor('2026-12-24', 'here', [everywhere, here])).toBeNull()
  })
})
