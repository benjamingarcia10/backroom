import { describe, expect, it } from 'vitest'
import { PAY_PERIODS } from '../../src/shared/domain.ts'
import { payPeriodAfter, payPeriodBefore, payPeriodContaining, payPeriodNeedsAnchor } from '../../src/shared/payPeriod.ts'
import { addDays } from '../../src/shared/time.ts'

describe('pay periods', () => {
  it('counts weekly and two-weekly periods from the anchor, forwards and backwards', () => {
    const biweekly = { payPeriod: 'biweekly', payPeriodAnchor: '2026-01-05' } as const
    expect(payPeriodContaining('2026-01-05', biweekly)).toEqual({ start: '2026-01-05', end: '2026-01-18' })
    expect(payPeriodContaining('2026-01-18', biweekly)).toEqual({ start: '2026-01-05', end: '2026-01-18' })
    expect(payPeriodContaining('2026-01-19', biweekly)).toEqual({ start: '2026-01-19', end: '2026-02-01' })
    expect(payPeriodContaining('2026-01-04', biweekly)).toEqual({ start: '2025-12-22', end: '2026-01-04' })
    expect(payPeriodContaining('2026-03-08', biweekly)).toEqual({ start: '2026-03-02', end: '2026-03-15' })

    const weekly = { payPeriod: 'weekly', payPeriodAnchor: '2026-01-03' } as const
    expect(payPeriodContaining('2026-01-08', weekly)).toEqual({ start: '2026-01-03', end: '2026-01-09' })
    expect(payPeriodContaining('2025-12-31', weekly)).toEqual({ start: '2025-12-27', end: '2026-01-02' })
  })

  it('follows the calendar for twice-monthly and monthly periods', () => {
    const semimonthly = { payPeriod: 'semimonthly', payPeriodAnchor: null } as const
    expect(payPeriodContaining('2026-02-15', semimonthly)).toEqual({ start: '2026-02-01', end: '2026-02-15' })
    expect(payPeriodContaining('2026-02-16', semimonthly)).toEqual({ start: '2026-02-16', end: '2026-02-28' })
    expect(payPeriodContaining('2028-02-29', semimonthly)).toEqual({ start: '2028-02-16', end: '2028-02-29' })

    const monthly = { payPeriod: 'monthly', payPeriodAnchor: null } as const
    expect(payPeriodContaining('2026-12-13', monthly)).toEqual({ start: '2026-12-01', end: '2026-12-31' })
    expect(payPeriodContaining('2026-04-30', monthly)).toEqual({ start: '2026-04-01', end: '2026-04-30' })
  })

  it('puts the last day of one period and the first day of the next on each side of the boundary, for every kind', () => {
    const cases = [
      { setting: { payPeriod: 'weekly', payPeriodAnchor: '2026-01-05' }, last: '2026-12-13', first: '2026-12-14' },
      { setting: { payPeriod: 'biweekly', payPeriodAnchor: '2026-01-05' }, last: '2026-12-20', first: '2026-12-21' },
      { setting: { payPeriod: 'semimonthly', payPeriodAnchor: null }, last: '2026-12-15', first: '2026-12-16' },
      { setting: { payPeriod: 'monthly', payPeriodAnchor: null }, last: '2026-12-31', first: '2027-01-01' },
    ] as const
    for (const { setting, last, first } of cases) {
      const before = payPeriodContaining(last, setting)
      const after = payPeriodContaining(first, setting)
      expect(before.end, setting.payPeriod).toBe(last)
      expect(after.start, setting.payPeriod).toBe(first)
      expect(payPeriodAfter(before, setting), setting.payPeriod).toEqual(after)
      expect(payPeriodBefore(after, setting), setting.payPeriod).toEqual(before)
    }
  })

  it('steps across month and year ends for the calendar kinds', () => {
    const semimonthly = { payPeriod: 'semimonthly', payPeriodAnchor: null } as const
    expect(payPeriodAfter({ start: '2026-02-16', end: '2026-02-28' }, semimonthly)).toEqual({ start: '2026-03-01', end: '2026-03-15' })
    expect(payPeriodBefore({ start: '2027-01-01', end: '2027-01-15' }, semimonthly)).toEqual({ start: '2026-12-16', end: '2026-12-31' })

    const monthly = { payPeriod: 'monthly', payPeriodAnchor: null } as const
    expect(payPeriodBefore({ start: '2028-03-01', end: '2028-03-31' }, monthly)).toEqual({ start: '2028-02-01', end: '2028-02-29' })
  })

  it('covers every day exactly once when stepped through a year', () => {
    for (const payPeriod of PAY_PERIODS) {
      const setting = { payPeriod, payPeriodAnchor: '2026-01-07' }
      let period = payPeriodContaining('2026-01-01', setting)
      let day = period.start
      while (period.start <= '2026-12-31') {
        expect(period.start, payPeriod).toBe(day)
        day = addDays(period.end, 1)
        period = payPeriodAfter(period, setting)
      }
    }
  })

  it('asks for an anchor only where the calendar does not decide', () => {
    expect(payPeriodNeedsAnchor('weekly')).toBe(true)
    expect(payPeriodNeedsAnchor('biweekly')).toBe(true)
    expect(payPeriodNeedsAnchor('semimonthly')).toBe(false)
    expect(payPeriodNeedsAnchor('monthly')).toBe(false)
  })
})
