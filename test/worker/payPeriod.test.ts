import { describe, expect, it } from 'vitest'
import { payPeriodContaining, payPeriodNeedsAnchor } from '../../src/shared/payPeriod.ts'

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

  it('asks for an anchor only where the calendar does not decide', () => {
    expect(payPeriodNeedsAnchor('weekly')).toBe(true)
    expect(payPeriodNeedsAnchor('biweekly')).toBe(true)
    expect(payPeriodNeedsAnchor('semimonthly')).toBe(false)
    expect(payPeriodNeedsAnchor('monthly')).toBe(false)
  })
})
