import type { PayPeriod } from './domain.ts'
import { addDays, daysBetween, type DateRange, type IsoDate } from './time.ts'

export const PAY_PERIOD_LABELS: Record<PayPeriod, string> = {
  weekly: 'Every week',
  biweekly: 'Every two weeks',
  semimonthly: 'Twice a month',
  monthly: 'Every month',
}

export const PAY_PERIOD_HINTS: Record<PayPeriod, string> = {
  weekly: 'Seven days, starting on the same weekday.',
  biweekly: 'Fourteen days, starting on the same weekday.',
  semimonthly: 'The 1st to the 15th, then the 16th to the end of the month.',
  monthly: 'The 1st to the end of the month.',
}

export interface PayPeriodSetting {
  payPeriod: PayPeriod
  /** The first day of any one pay period. Weekly and two-weekly periods count from it. */
  payPeriodAnchor: IsoDate | null
}

/** A weekly or two-weekly period needs a known first day. The other two follow the calendar. */
export function payPeriodNeedsAnchor(payPeriod: PayPeriod): boolean {
  return payPeriod === 'weekly' || payPeriod === 'biweekly'
}

function lastDayOfMonth(date: IsoDate): IsoDate {
  const [year, month] = date.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

/** The pay period that holds `date`. */
export function payPeriodContaining(date: IsoDate, setting: PayPeriodSetting): DateRange {
  const month = date.slice(0, 8)
  switch (setting.payPeriod) {
    case 'monthly':
      return { start: `${month}01`, end: lastDayOfMonth(date) }
    case 'semimonthly':
      return Number(date.slice(8)) <= 15
        ? { start: `${month}01`, end: `${month}15` }
        : { start: `${month}16`, end: lastDayOfMonth(date) }
    case 'weekly':
    case 'biweekly': {
      const length = setting.payPeriod === 'weekly' ? 7 : 14
      // 1970-01-05 was a Monday. It only stands in when a stored anchor is missing.
      const anchor = setting.payPeriodAnchor ?? '1970-01-05'
      const into = ((daysBetween(anchor, date) % length) + length) % length
      const start = addDays(date, -into)
      return { start, end: addDays(start, length - 1) }
    }
  }
}

export function payPeriodAfter(period: DateRange, setting: PayPeriodSetting): DateRange {
  return payPeriodContaining(addDays(period.end, 1), setting)
}

export function payPeriodBefore(period: DateRange, setting: PayPeriodSetting): DateRange {
  return payPeriodContaining(addDays(period.start, -1), setting)
}
