import { describe, expect, it } from 'vitest'
import {
  conflictReason,
  findConflicts,
  type ApprovedTimeOff,
  type AvailabilityRule,
  type ConflictShift,
} from '../../src/worker/schedule/conflicts.ts'

const hour = (h: number, m = 0) => h * 60 + m
const shift = (id: string, date: string, starts: number, ends: number, personId = 'ana'): ConflictShift => ({ id, personId, date, starts, ends })
const off = (firstDay: string, lastDay = firstDay, personId = 'ana'): ApprovedTimeOff => ({ id: `off-${firstDay}`, personId, firstDay, lastDay })
const unavailable = (weekday: number, personId = 'ana'): AvailabilityRule => ({ personId, weekday, kind: 'unavailable', starts: null, ends: null })
const window = (weekday: number, starts: number, ends: number, personId = 'ana'): AvailabilityRule => ({ personId, weekday, kind: 'window', starts, ends })

// 2031-03-02 is a Sunday, 2031-03-03 a Monday.
const SUN = '2031-03-02'
const MON = '2031-03-03'
const TUE = '2031-03-04'

const kinds = (subject: ConflictShift, context: { shifts?: ConflictShift[]; rules?: AvailabilityRule[]; timeOff?: ApprovedTimeOff[] }) =>
  findConflicts([subject], { shifts: [], rules: [], timeOff: [], ...context }).map((conflict) => conflict.kind)

describe('double booking', () => {
  const nine = shift('a', MON, hour(9), hour(17))
  it.each([
    ['the same hours', shift('b', MON, hour(9), hour(17)), true],
    ['an overlap of one minute', shift('b', MON, hour(16, 59), hour(20)), true],
    ['a shift that starts as the other ends', shift('b', MON, hour(17), hour(20)), false],
    ['a shift that ends as the other starts', shift('b', MON, hour(6), hour(9)), false],
    ['another day', shift('b', TUE, hour(9), hour(17)), false],
    ['another person', shift('b', MON, hour(9), hour(17), 'ben'), false],
    ['the shift itself', nine, false],
  ])('%s', (_name, other, clashes) => {
    expect(kinds(nine, { shifts: [other] })).toEqual(clashes ? ['double_booking'] : [])
  })

  it('names the other shift, for both of a pair', () => {
    const late = shift('b', MON, hour(16), hour(20))
    const found = findConflicts([nine, late], { shifts: [nine, late], rules: [], timeOff: [] })
    expect(found).toEqual([
      { kind: 'double_booking', shiftId: 'a', personId: 'ana', other: late },
      { kind: 'double_booking', shiftId: 'b', personId: 'ana', other: nine },
    ])
  })
})

describe('overnight overlap', () => {
  const night = shift('n', SUN, hour(22), hour(6))
  it.each([
    ['Monday 05:00 meets a Sunday shift that ends at 06:00', shift('m', MON, hour(5), hour(9)), true],
    ['Monday 06:00 starts as it ends', shift('m', MON, hour(6), hour(9)), false],
    ['Sunday evening before it starts', shift('m', SUN, hour(17), hour(22)), false],
    ['Saturday night into Sunday morning', shift('m', '2031-03-01', hour(23), hour(7)), false],
    ['Saturday night that runs past its start', shift('m', '2031-03-01', hour(23), hour(22, 30)), true],
  ])('%s', (_name, other, clashes) => {
    expect(kinds(night, { shifts: [other] })).toEqual(clashes ? ['double_booking'] : [])
    expect(kinds(other, { shifts: [night] })).toEqual(clashes ? ['double_booking'] : [])
  })
})

describe('approved time off', () => {
  it.each([
    ['a shift on the day off', shift('a', MON, hour(9), hour(17)), off(MON), true],
    ['a shift inside a range', shift('a', MON, hour(9), hour(17)), off(SUN, TUE), true],
    ['a shift the day before', shift('a', SUN, hour(9), hour(17)), off(MON), false],
    ['a shift the day after', shift('a', TUE, hour(9), hour(17)), off(MON), false],
    ['a night shift that runs into the day off', shift('a', SUN, hour(22), hour(6)), off(MON), true],
    ['a night shift that starts on the last day off', shift('a', MON, hour(22), hour(6)), off(MON), true],
    ['a night shift that ends as the day off starts', shift('a', SUN, hour(16), hour(0)), off(MON), false],
    ["someone else's time off", shift('a', MON, hour(9), hour(17)), off(MON, MON, 'ben'), false],
  ])('%s', (_name, subject, away, clashes) => {
    expect(kinds(subject, { timeOff: [away] })).toEqual(clashes ? ['time_off'] : [])
  })

  it('carries the dates of the request', () => {
    expect(findConflicts([shift('a', MON, hour(9), hour(17))], { shifts: [], rules: [], timeOff: [off(SUN, TUE)] })).toEqual([
      { kind: 'time_off', shiftId: 'a', personId: 'ana', timeOffId: `off-${SUN}`, firstDay: SUN, lastDay: TUE },
    ])
  })
})

describe('availability', () => {
  it.each([
    ['no rules at all', shift('a', MON, hour(9), hour(17)), [], null],
    ['a day marked unavailable', shift('a', MON, hour(9), hour(17)), [unavailable(1)], 1],
    ['a rule for another weekday', shift('a', MON, hour(9), hour(17)), [unavailable(2)], null],
    ["someone else's rule", shift('a', MON, hour(9), hour(17)), [unavailable(1, 'ben')], null],
    ['a shift inside the window', shift('a', MON, hour(9), hour(13)), [window(1, hour(8), hour(14))], null],
    ['a shift that fills the window exactly', shift('a', MON, hour(8), hour(14)), [window(1, hour(8), hour(14))], null],
    ['a shift that starts before the window', shift('a', MON, hour(7), hour(13)), [window(1, hour(8), hour(14))], 1],
    ['a shift that ends after the window', shift('a', MON, hour(9), hour(15)), [window(1, hour(8), hour(14))], 1],
    ['a night shift inside a window past midnight', shift('a', MON, hour(18), hour(1)), [window(1, hour(17), hour(2))], null],
    ['a night shift longer than a window past midnight', shift('a', MON, hour(18), hour(3)), [window(1, hour(17), hour(2)), unavailable(2)], 2],
    ['a night shift into a free next day', shift('a', SUN, hour(22), hour(6)), [], null],
    ['a night shift into an unavailable next day', shift('a', SUN, hour(22), hour(6)), [unavailable(1)], 1],
    ['a night shift into a next day that starts later', shift('a', SUN, hour(22), hour(6)), [window(1, hour(9), hour(17))], 1],
    ['a night shift that ends at midnight before an unavailable day', shift('a', SUN, hour(16), hour(0)), [unavailable(1)], null],
    ['an early shift covered by the window of the night before', shift('a', MON, hour(0), hour(2)), [window(0, hour(20), hour(3)), unavailable(1)], null],
  ])('%s', (_name, subject, rules, brokenWeekday) => {
    const found = findConflicts([subject], { shifts: [], rules, timeOff: [] })
    expect(found.map((conflict) => (conflict.kind === 'availability' ? conflict.rule.weekday : conflict.kind))).toEqual(
      brokenWeekday === null ? [] : [brokenWeekday],
    )
  })
})

describe('a shift with several conflicts', () => {
  it('lists each one, double booking first', () => {
    const subject = shift('a', MON, hour(9), hour(17))
    expect(kinds(subject, { shifts: [shift('b', MON, hour(12), hour(20))], rules: [unavailable(1)], timeOff: [off(MON)] })).toEqual([
      'double_booking',
      'time_off',
      'availability',
    ])
  })

  it('finds nothing in a clean week', () => {
    const week = [shift('a', MON, hour(9), hour(17)), shift('b', TUE, hour(9), hour(17)), shift('c', MON, hour(9), hour(17), 'ben')]
    expect(findConflicts(week, { shifts: week, rules: [window(1, hour(8), hour(18))], timeOff: [off('2031-03-05')] })).toEqual([])
  })
})

describe('conflictReason', () => {
  const subject = shift('a', MON, hour(9), hour(17))
  const reasons = (context: { shifts?: ConflictShift[]; rules?: AvailabilityRule[]; timeOff?: ApprovedTimeOff[] }) =>
    findConflicts([subject], { shifts: [], rules: [], timeOff: [], ...context }).map((conflict) => conflictReason(conflict, 'Ana', 'en-US'))

  it('names the person and the reason', () => {
    expect(reasons({ shifts: [shift('b', MON, hour(12), hour(20))] })).toEqual(['Ana already works 12:00 PM – 8:00 PM on Monday, March 3.'])
    expect(reasons({ timeOff: [off(MON)] })).toEqual(['Ana has approved time off on Monday, March 3.'])
    expect(reasons({ timeOff: [off(SUN, TUE)] })).toEqual(['Ana has approved time off, Mar 2 – 4.'])
    expect(reasons({ rules: [unavailable(1)] })).toEqual(['Ana is not available on Mondays.'])
    expect(reasons({ rules: [window(1, hour(12), hour(18))] })).toEqual(['Ana is only available 12:00 PM – 6:00 PM on Mondays.'])
  })
})
