import { describe, expect, it } from 'vitest'
import { mayWorkOn, WORK_GRACE_MINUTES } from '../../src/shared/domain.ts'
import { zonedInstant } from '../../src/shared/time.ts'

const ZONE = 'America/Chicago'
const DAY = '2031-06-09'
const NEXT = '2031-06-10'
const at = (date: string, hour: number, minute = 0) => zonedInstant(date, hour * 60 + minute, ZONE)
const staffWith = (...shifts: Array<{ date: string; starts: number; ends: number }>) => ({ role: 'staff' as const, shiftsThere: shifts })

const overnight = { date: DAY, starts: 22 * 60, ends: 2 * 60 }
const lateEvening = { date: DAY, starts: 15 * 60, ends: 23 * 60 }

describe('who may work a day’s checklists and tasks', () => {
  it('gives a grace of two hours after a shift ends', () => {
    expect(WORK_GRACE_MINUTES).toBe(120)
  })

  it('lets staff work the day of a shift they have there, all that day', () => {
    const dayShift = staffWith({ date: DAY, starts: 9 * 60, ends: 17 * 60 })
    expect(mayWorkOn(dayShift, DAY, at(DAY, 8), ZONE)).toBe(true)
    expect(mayWorkOn(dayShift, DAY, at(DAY, 23, 30), ZONE)).toBe(true)
  })

  it('lets staff on an overnight shift work its day after midnight', () => {
    expect(mayWorkOn(staffWith(overnight), DAY, at(NEXT, 1), ZONE)).toBe(true)
  })

  it('lets staff work the day until the grace after their shift ends, and not after', () => {
    expect(mayWorkOn(staffWith(overnight), DAY, at(NEXT, 4), ZONE)).toBe(true)
    expect(mayWorkOn(staffWith(overnight), DAY, at(NEXT, 4, 1), ZONE)).toBe(false)
    expect(mayWorkOn(staffWith(lateEvening), DAY, at(NEXT, 0, 30), ZONE)).toBe(true)
    expect(mayWorkOn(staffWith(lateEvening), DAY, at(NEXT, 1, 1), ZONE)).toBe(false)
  })

  it('does not open the next day to a shift that has not started on it', () => {
    expect(mayWorkOn(staffWith(overnight), NEXT, at(NEXT, 1), ZONE)).toBe(false)
  })

  it('refuses staff with no shift on the day, and a day ahead', () => {
    expect(mayWorkOn(staffWith(), DAY, at(DAY, 12), ZONE)).toBe(false)
    expect(mayWorkOn(staffWith({ date: NEXT, starts: 9 * 60, ends: 17 * 60 }), NEXT, at(DAY, 23), ZONE)).toBe(false)
  })

  it('lets a manager or an owner work any day without a shift', () => {
    expect(mayWorkOn({ role: 'manager', shiftsThere: [] }, '2031-01-01', at(DAY, 12), ZONE)).toBe(true)
    expect(mayWorkOn({ role: 'owner', shiftsThere: [] }, NEXT, at(DAY, 12), ZONE)).toBe(true)
  })
})
