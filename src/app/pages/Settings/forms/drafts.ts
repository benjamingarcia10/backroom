import type { LocationSummary, ShiftTemplateSummary, SpecialDaySummary } from '../../../../shared/api.ts'
import type { PayPeriod } from '../../../../shared/domain.ts'
import type { LocationDraft, ShiftTemplateDraft, SpecialDayDraft } from '../../../../shared/schemas.ts'
import { parseTimeInput, toTimeInput, weekStartOf, type IsoDate } from '../../../../shared/time.ts'

/**
 * What a form holds while a person types. Times stay as the text of their
 * inputs, because a half-typed time is not yet a number. `to...Input` turns a
 * form into the request body, with NaN for a time that is missing, which the
 * schema reports on that field.
 */

export interface BusinessForm {
  name: string
  timeZone: string
  weekStart: number
  payPeriod: PayPeriod
  payPeriodAnchor: string
}

export interface DayForm {
  open: boolean
  opens: string
  closes: string
}

export interface LocationForm {
  /** Stable across edits, for React keys. Not sent. */
  key: string
  name: string
  address: string
  pastMidnight: boolean
  /** Indexed by weekday, 0 for Sunday. */
  days: DayForm[]
}

export interface ShiftTemplateForm {
  key: string
  name: string
  locationId: string
  starts: string
  ends: string
  /** 0 is Sunday. All seven means every day. */
  weekdays: number[]
}

export interface SpecialDayForm {
  date: string
  label: string
  locationId: string
  closed: boolean
  opens: string
  closes: string
}

let nextKey = 0
export const newKey = () => `new-${nextKey++}`

const minutes = (value: string) => parseTimeInput(value) ?? Number.NaN

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function newBusinessForm(today: IsoDate): BusinessForm {
  return {
    name: '',
    timeZone: browserTimeZone(),
    weekStart: 1,
    payPeriod: 'biweekly',
    payPeriodAnchor: weekStartOf(today, 1),
  }
}

/** Monday to Friday, nine to five: a starting point that most shops only nudge. */
export function newLocationForm(name = ''): LocationForm {
  return {
    key: newKey(),
    name,
    address: '',
    pastMidnight: false,
    days: Array.from({ length: 7 }, (_, weekday) => ({
      open: weekday >= 1 && weekday <= 5,
      opens: '09:00',
      closes: '17:00',
    })),
  }
}

export function locationForm(location: LocationSummary): LocationForm {
  const form = newLocationForm(location.name)
  form.key = location.id
  form.address = location.address ?? ''
  form.pastMidnight = location.hours.some((day) => day.closes < day.opens)
  form.days = form.days.map((day, weekday) => {
    const hours = location.hours.find((entry) => entry.weekday === weekday)
    return hours ? { open: true, opens: toTimeInput(hours.opens), closes: toTimeInput(hours.closes) } : { ...day, open: false }
  })
  return form
}

/** Open days in weekday order, which is also the order of `hours` in the request body. */
export function openWeekdays(form: LocationForm): number[] {
  return form.days.flatMap((day, weekday) => (day.open ? [weekday] : []))
}

export function toLocationInput(form: LocationForm): LocationDraft {
  return {
    name: form.name,
    address: form.address,
    pastMidnight: form.pastMidnight,
    hours: openWeekdays(form).map((weekday) => ({
      weekday,
      opens: minutes(form.days[weekday]?.opens ?? ''),
      closes: minutes(form.days[weekday]?.closes ?? ''),
    })),
  }
}

export function newShiftTemplateForm(name = '', starts = '09:00', ends = '17:00'): ShiftTemplateForm {
  return { key: newKey(), name, locationId: '', starts, ends, weekdays: [0, 1, 2, 3, 4, 5, 6] }
}

export function shiftTemplateForm(template: ShiftTemplateSummary): ShiftTemplateForm {
  return {
    key: template.id,
    name: template.name,
    locationId: template.locationId ?? '',
    starts: toTimeInput(template.starts),
    ends: toTimeInput(template.ends),
    weekdays: template.weekdays,
  }
}

export function toShiftTemplateInput(form: ShiftTemplateForm): ShiftTemplateDraft {
  return {
    name: form.name,
    locationId: form.locationId || null,
    starts: minutes(form.starts),
    ends: minutes(form.ends),
    weekdays: form.weekdays,
  }
}

/**
 * Shifts to offer in the wizard, cut from the first location's first open
 * day: a long day splits into a morning and an afternoon, a short one stays whole.
 */
export function suggestedShiftTemplates(location: LocationForm | undefined): ShiftTemplateForm[] {
  const day = location?.days.find((candidate) => candidate.open)
  const opens = day && parseTimeInput(day.opens)
  const closes = day && parseTimeInput(day.closes)
  if (opens === null || opens === undefined || closes === null || closes === undefined || closes <= opens) {
    return [newShiftTemplateForm('Full day')]
  }
  if (closes - opens < 6 * 60) return [newShiftTemplateForm('Full day', toTimeInput(opens), toTimeInput(closes))]
  const middle = Math.round((opens + closes) / 2 / 30) * 30
  return [
    newShiftTemplateForm('Morning', toTimeInput(opens), toTimeInput(middle)),
    newShiftTemplateForm('Afternoon', toTimeInput(middle), toTimeInput(closes)),
  ]
}

export function newSpecialDayForm(date: IsoDate): SpecialDayForm {
  return { date, label: '', locationId: '', closed: true, opens: '10:00', closes: '16:00' }
}

export function specialDayForm(day: SpecialDaySummary): SpecialDayForm {
  const closed = day.opens === null || day.closes === null
  return {
    date: day.date,
    label: day.label,
    locationId: day.locationId ?? '',
    closed,
    opens: closed ? '10:00' : toTimeInput(day.opens ?? 0),
    closes: closed ? '16:00' : toTimeInput(day.closes ?? 0),
  }
}

export function toSpecialDayInput(form: SpecialDayForm): SpecialDayDraft {
  return {
    date: form.date,
    label: form.label,
    locationId: form.locationId || null,
    closed: form.closed,
    opens: form.closed ? null : minutes(form.opens),
    closes: form.closed ? null : minutes(form.closes),
  }
}
