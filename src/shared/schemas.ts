/**
 * The shape of every request body. The Worker parses a body with these at the
 * route, and a form checks itself with the same schema before it sends, so a
 * person sees the same message whichever side catches the mistake. Each
 * message says what to do, because it is shown under the field as written.
 */
import { z } from 'zod'
import { AVAILABILITY_KINDS, isGuessablePin, MAX_TIME_OFF_DAYS, PAY_PERIODS, ROLES } from './domain.ts'
import { MODULES } from './modules.ts'
import { LOG_FIELD_KINDS, MAX_LOG_FIELDS, MAX_TREND_DAYS } from './log.ts'
import { payPeriodNeedsAnchor } from './payPeriod.ts'
import { daysBetween, isIsoDate, isValidTimeZone } from './time.ts'

const minutes = z
  .number({ error: 'Enter a time.' })
  .int('Enter a time.')
  .min(0, 'Enter a time.')
  .max(1439, 'Enter a time.')
const weekday = z.number().int().min(0).max(6)
const weekdayChoice = z
  .array(weekday)
  .min(1, 'Choose at least one day.')
  .max(7)
  .refine((days) => new Set(days).size === days.length, 'Choose each day once.')
const isoDate = (message: string) => z.string().refine(isIsoDate, message)

const text = (empty: string, max = 80) =>
  z
    .string()
    .trim()
    .min(1, empty)
    .max(max, `Keep this under ${max} characters.`)

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${max} characters.`)
    .nullish()
    .transform((value) => value || null)

const idOrEverywhere = z
  .string()
  .nullish()
  .transform((value) => value || null)

export const businessSchema = z
  .object({
    name: text('Enter the name of your business.'),
    timeZone: z.string().refine(isValidTimeZone, 'Choose a time zone from the list.'),
    weekStart: weekday,
    payPeriod: z.enum(PAY_PERIODS),
    payPeriodAnchor: isoDate('Choose the first day of a pay period.').nullish().transform((value) => value ?? null),
  })
  .superRefine((value, context) => {
    if (payPeriodNeedsAnchor(value.payPeriod) && !value.payPeriodAnchor) {
      context.addIssue({ code: 'custom', path: ['payPeriodAnchor'], message: 'Choose the first day of a pay period.' })
    }
  })
  .transform((value) => ({
    ...value,
    payPeriodAnchor: payPeriodNeedsAnchor(value.payPeriod) ? value.payPeriodAnchor : null,
  }))

export const locationSchema = z
  .object({
    name: text('Give this location a name.'),
    address: optionalText(200),
    /** Lets a closing time sit below the opening time, for a place that closes after midnight. */
    pastMidnight: z.boolean().default(false),
    /** One entry per open weekday. A weekday with no entry is closed. */
    hours: z.array(z.object({ weekday, opens: minutes, closes: minutes })).max(7),
  })
  .superRefine((value, context) => {
    const seen = new Set<number>()
    value.hours.forEach((day, index) => {
      if (seen.has(day.weekday)) {
        context.addIssue({ code: 'custom', path: ['hours', index, 'opens'], message: 'This weekday is listed twice.' })
      }
      seen.add(day.weekday)
      if (day.closes === day.opens) {
        context.addIssue({
          code: 'custom',
          path: ['hours', index, 'closes'],
          message: 'Closing time must differ from opening time.',
        })
      } else if (day.closes < day.opens && !value.pastMidnight) {
        context.addIssue({
          code: 'custom',
          path: ['hours', index, 'closes'],
          message: 'Closing time must be after opening time. Turn on "Open past midnight" if this is right.',
        })
      }
    })
  })

export const shiftTemplateSchema = z
  .object({
    name: text('Give this shift a name.', 40),
    locationId: idOrEverywhere,
    starts: minutes,
    ends: minutes,
    /** Left out, the shift is offered every day, as every usual shift was before it had days. */
    weekdays: weekdayChoice.default(() => [0, 1, 2, 3, 4, 5, 6]),
  })
  .superRefine((value, context) => {
    if (value.starts === value.ends) {
      context.addIssue({ code: 'custom', path: ['ends'], message: 'End time must differ from start time.' })
    }
  })

export const specialDaySchema = z
  .object({
    date: isoDate('Choose a date.'),
    label: text('Say what the day is, such as "Holiday hours".', 60),
    locationId: idOrEverywhere,
    closed: z.boolean(),
    opens: minutes.nullish().transform((value) => value ?? null),
    closes: minutes.nullish().transform((value) => value ?? null),
  })
  .superRefine((value, context) => {
    if (value.closed) return
    if (value.opens === null) context.addIssue({ code: 'custom', path: ['opens'], message: 'Enter an opening time.' })
    if (value.closes === null) context.addIssue({ code: 'custom', path: ['closes'], message: 'Enter a closing time.' })
    if (value.opens !== null && value.opens === value.closes) {
      context.addIssue({ code: 'custom', path: ['closes'], message: 'Closing time must differ from opening time.' })
    }
  })
  .transform((value) => (value.closed ? { ...value, opens: null, closes: null } : value))

export const modulesSchema = z.object({ modules: z.array(z.enum(MODULES)) })

export const setupSchema = z.object({
  ownerName: text('Enter your name.'),
  business: businessSchema,
  locations: z.array(locationSchema).min(1, 'Add at least one location.').max(20),
  shiftTemplates: z.array(shiftTemplateSchema).max(20),
  modules: z.array(z.enum(MODULES)),
  /** Names of empty checklists to start each location with, such as Opening and Closing. */
  checklists: z.array(text('Name the checklist.', 40)).max(10).default([]),
})

const email = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Enter their email address.')
  .max(254, 'That email address is too long.')
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a full email address, such as name@example.com.')

export const inviteSchema = z.object({
  displayName: text('Enter their name.'),
  email,
  role: z.enum(ROLES),
})

export const personUpdateSchema = z
  .object({
    displayName: text('Enter their name.').optional(),
    role: z.enum(ROLES).optional(),
  })
  .refine((value) => value.displayName !== undefined || value.role !== undefined, 'Nothing to change.')

const shiftFields = {
  personId: z.string({ error: 'Choose a person.' }).min(1, 'Choose a person.'),
  date: isoDate('Choose a day.'),
  starts: minutes,
  ends: minutes,
  note: optionalText(200),
  /** Set after a save came back with conflicts and the manager chose to save anyway. */
  override: z.boolean().optional().default(false),
}

function refuseZeroLength(value: { starts: number; ends: number }, context: z.RefinementCtx) {
  if (value.starts === value.ends) {
    context.addIssue({ code: 'custom', path: ['ends'], message: 'End time must differ from start time.' })
  }
}

/** A new shift. An end at or below the start means the shift ends the next day. */
export const shiftSchema = z
  .object({ locationId: z.string().min(1, 'Choose a location.'), ...shiftFields })
  .superRefine(refuseZeroLength)

/** A change to a shift. `version` is the one the editor read, so a save over someone else's change is refused. */
export const shiftUpdateSchema = z
  .object({ version: z.number().int().min(1), ...shiftFields })
  .superRefine(refuseZeroLength)

/** One location's week, named by its first day. */
export const weekRefSchema = z.object({
  locationId: z.string().min(1, 'Choose a location.'),
  weekStart: isoDate('Choose a week.'),
})

const markdown = (empty: string | null, max: number, tooLong: string) => {
  const base = z.string({ error: empty ?? 'Enter some text.' }).max(max, tooLong)
  return empty ? base.trim().min(1, empty) : base
}

const announcementBody = markdown('Write the message for the team.', 10_000, 'Keep a post under 10,000 characters.')
const lastDay = isoDate('Choose a date, or leave it empty to keep the post up.')

export const announcementSchema = z.object({
  title: text('Give the post a title.', 120),
  body: announcementBody,
  pinned: z.boolean().default(false),
  expiresOn: lastDay.nullish().transform((value) => value ?? null),
})

export const announcementUpdateSchema = z
  .object({
    title: text('Give the post a title.', 120).optional(),
    body: announcementBody.optional(),
    pinned: z.boolean().optional(),
    expiresOn: lastDay.nullable().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'Nothing to change.')

export const handbookPageSchema = z.object({
  title: text('Give the page a title.', 120),
  body: markdown(null, 100_000, 'Keep a page under 100,000 characters. Split it into two pages.'),
  /** The page's `revision` when the editor opened it. */
  expectedRevision: z.number().int().min(0).optional(),
})

export const handbookOrderSchema = z.object({ ids: z.array(z.string().min(1)).max(1000) })

/** The address of an hours report. Each part may be left out, but one that is there must be real. */
export const hoursQuerySchema = z.object({
  date: isoDate('Name a real day, written as YYYY-MM-DD.').optional(),
  location: z.string().min(1, 'Name a location, or leave it out for every location.').optional(),
  person: z.string().min(1, 'Name a person, or leave it out for everyone.').optional(),
})

/** The version of the shift to remove, from the query string. */
export const shiftVersionSchema = z.object({
  version: z.coerce.number({ error: 'Name the version of the shift to remove.' }).int().min(1, 'Name the version of the shift to remove.'),
})

const timeOfDayOrNull = minutes.nullish().transform((value) => value ?? null)

/** One weekday of a person's availability. `window` gives the hours they can work, and an end at or below the start runs past midnight. */
const availabilityDaySchema = z
  .object({
    weekday,
    kind: z.enum(AVAILABILITY_KINDS),
    starts: timeOfDayOrNull,
    ends: timeOfDayOrNull,
  })
  .superRefine((value, context) => {
    if (value.kind !== 'window') return
    if (value.starts === null) context.addIssue({ code: 'custom', path: ['starts'], message: 'Enter a time.' })
    if (value.ends === null) context.addIssue({ code: 'custom', path: ['ends'], message: 'Enter a time.' })
    if (value.starts !== null && value.starts === value.ends) {
      context.addIssue({ code: 'custom', path: ['ends'], message: 'End time must differ from start time.' })
    }
  })
  .transform((value) => (value.kind === 'window' ? value : { ...value, starts: null, ends: null }))

/** A person's whole week. A weekday left out is available all day. */
export const availabilitySchema = z.object({
  days: z
    .array(availabilityDaySchema)
    .max(7)
    .refine((days) => new Set(days.map((day) => day.weekday)).size === days.length, 'Each weekday can be listed once.'),
})

/** Whole days away, first to last inclusive. */
export const timeOffRequestSchema = z
  .object({
    firstDay: isoDate('Choose the first day.'),
    lastDay: isoDate('Choose the last day.'),
    note: optionalText(200),
  })
  .superRefine((value, context) => {
    if (!isIsoDate(value.firstDay) || !isIsoDate(value.lastDay)) return
    if (value.lastDay < value.firstDay) {
      context.addIssue({ code: 'custom', path: ['lastDay'], message: 'The last day must be on or after the first day.' })
    } else if (daysBetween(value.firstDay, value.lastDay) >= MAX_TIME_OFF_DAYS) {
      context.addIssue({ code: 'custom', path: ['lastDay'], message: `Keep a request under ${MAX_TIME_OFF_DAYS} days. Ask for a longer leave in parts.` })
    }
  })

export const timeOffDecisionSchema = z.object({ note: optionalText(200) })

/** A checklist and its steps in order. Saving replaces the steps; a day's checklist already made keeps its own copy. */
export const checklistTemplateSchema = z.object({
  name: text('Name the checklist, such as Opening.', 40),
  locationId: z.string({ error: 'Choose a location.' }).min(1, 'Choose a location.'),
  weekdays: weekdayChoice,
  items: z.array(z.object({ label: text('Write the step, or remove it.', 120) })).max(60, 'Keep a checklist under 60 steps.'),
})

/** A task for one day at one location, and optionally for one shift that day. */
export const taskSchema = z.object({
  title: text('Say what needs doing.', 120),
  locationId: z.string({ error: 'Choose a location.' }).min(1, 'Choose a location.'),
  date: isoDate('Choose a day.'),
  shiftId: z
    .string()
    .nullish()
    .transform((value) => value || null),
})

/** A task that is made again every week on the chosen days. */
export const recurringTaskSchema = z.object({
  title: text('Say what needs doing.', 120),
  locationId: z.string({ error: 'Choose a location.' }).min(1, 'Choose a location.'),
  weekdays: weekdayChoice,
})

/** Ticks or unticks an item or a task. Sending the same value twice changes nothing the second time. */
export const doneSchema = z.object({ done: z.boolean() })

export type BusinessInput = z.infer<typeof businessSchema>
export type LocationInput = z.infer<typeof locationSchema>
export type ShiftTemplateInput = z.infer<typeof shiftTemplateSchema>
export type SpecialDayInput = z.infer<typeof specialDaySchema>
export type SetupInput = z.infer<typeof setupSchema>
export type InviteInput = z.infer<typeof inviteSchema>
export type PersonUpdateInput = z.infer<typeof personUpdateSchema>
export type ShiftInput = z.infer<typeof shiftSchema>
export type ShiftUpdateInput = z.infer<typeof shiftUpdateSchema>
export type WeekRefInput = z.infer<typeof weekRefSchema>
export type AnnouncementInput = z.infer<typeof announcementSchema>
export type AnnouncementDraft = z.input<typeof announcementSchema>
export type HandbookPageInput = z.infer<typeof handbookPageSchema>
export type HoursQueryInput = z.infer<typeof hoursQuerySchema>

export type AvailabilityInput = z.infer<typeof availabilitySchema>
export type TimeOffRequestInput = z.infer<typeof timeOffRequestSchema>

export type ChecklistTemplateInput = z.infer<typeof checklistTemplateSchema>
export type TaskInput = z.infer<typeof taskSchema>
export type RecurringTaskInput = z.infer<typeof recurringTaskSchema>
export type ChecklistTemplateDraft = z.input<typeof checklistTemplateSchema>

/** What a form holds before it is parsed: the same fields, with optional ones still optional. */
export type BusinessDraft = z.input<typeof businessSchema>
export type LocationDraft = z.input<typeof locationSchema>
export type ShiftTemplateDraft = z.input<typeof shiftTemplateSchema>
export type SpecialDayDraft = z.input<typeof specialDaySchema>
export type SetupDraft = z.input<typeof setupSchema>
export type ShiftDraft = z.input<typeof shiftSchema>

export type FieldErrors = Record<string, string>

/** Zod issues as one message per field, keyed by the dotted path, such as `locations.0.hours.2.closes`. */
export function fieldErrors(error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): FieldErrors {
  const fields: FieldErrors = {}
  for (const issue of error.issues) fields[issue.path.join('.')] ??= issue.message
  return fields
}

/** Offers one of your shifts to a named coworker, or to anyone free to work it when `toPersonId` is left out. */
export const tradeOfferSchema = z.object({
  shiftId: z.string({ error: 'Choose a shift.' }).min(1, 'Choose a shift.'),
  toPersonId: idOrEverywhere,
  note: optionalText(200),
})

/** A manager's answer to a trade. `override` approves it even though the taker has a conflict. */
export const tradeDecisionSchema = z.object({
  note: optionalText(200),
  override: z.boolean().optional().default(false),
})

export type TradeOfferInput = z.infer<typeof tradeOfferSchema>
export type TradeDecisionInput = z.infer<typeof tradeDecisionSchema>

const logFieldShape = {
  label: text('Name the field.', 60),
  required: z.boolean().default(false),
  min: z.number({ error: 'Enter a number.' }).nullish().transform((value) => value ?? null),
  max: z.number({ error: 'Enter a number.' }).nullish().transform((value) => value ?? null),
}
const rangeInOrder = (field: { min: number | null; max: number | null }) => field.min === null || field.max === null || field.min <= field.max
const rangeMessage = { message: 'Make the highest value at least the lowest.', path: ['max'] }

/** A new shift log field. Its kind is chosen once, here. */
export const logFieldSchema = z
  .object({ ...logFieldShape, kind: z.enum(LOG_FIELD_KINDS, { error: 'Choose what kind of answer it takes.' }) })
  .refine(rangeInOrder, rangeMessage)

/** An edit to a field. The kind is left out on purpose: entries already recorded keep the kind they were recorded as. */
export const logFieldUpdateSchema = z.object(logFieldShape).refine(rangeInOrder, rangeMessage)

export const logFieldArchiveSchema = z.object({ archived: z.boolean() })

export const logFieldOrderSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(MAX_LOG_FIELDS * 4) })

const logPlace = {
  fieldId: z.string({ error: 'Choose a field.' }).min(1, 'Choose a field.'),
  locationId: z.string({ error: 'Choose a location.' }).min(1, 'Choose a location.'),
  date: isoDate('Choose a day.'),
  /** Whose entry. Leave it out for your own. */
  personId: z.string().min(1).optional(),
}

/** One field's value for a person's day at a location. Null or empty clears it. The value is checked against its field by `parseLogValue`. */
export const logEntrySchema = z.object({ ...logPlace, value: z.unknown() })

/** Adds one moment to a times field. Sending the same moment twice adds it once. */
export const logStampSchema = z.object({ ...logPlace, at: z.iso.datetime({ error: 'Send the moment as an ISO timestamp.' }) })

/** The most days one read of "my shifts" may span when it names its last day: six weeks of a month calendar, with room to spare. */
export const MY_SHIFTS_MAX_DAYS = 62

/** "My shifts" from a day on, today when it names none, and up to a last day when it names one. */
export const myShiftsQuerySchema = z
  .object({ from: isoDate('Name the first day as YYYY-MM-DD.').optional(), to: isoDate('Name the last day as YYYY-MM-DD.').optional() })
  .refine((range) => !range.to || (range.from !== undefined && range.from <= range.to), { message: 'Name a first day on or before the last.', path: ['to'] })
  .refine((range) => !range.to || !range.from || daysBetween(range.from, range.to) < MY_SHIFTS_MAX_DAYS, {
    message: `Choose ${MY_SHIFTS_MAX_DAYS} days or fewer.`,
    path: ['to'],
  })

export const logDayQuerySchema = z.object({ date: isoDate('Name a day as YYYY-MM-DD.') })

export const logTrendQuerySchema = z
  .object({ fieldId: z.string({ error: 'Choose a field.' }).min(1, 'Choose a field.'), from: isoDate('Choose the first day.'), to: isoDate('Choose the last day.') })
  .refine((range) => range.from <= range.to, { message: 'The last day must be on or after the first.', path: ['to'] })
  .refine((range) => daysBetween(range.from, range.to) < MAX_TREND_DAYS, { message: `Choose ${MAX_TREND_DAYS} days or fewer.`, path: ['to'] })

export type LogFieldInput = z.infer<typeof logFieldSchema>
export type LogFieldUpdateInput = z.infer<typeof logFieldUpdateSchema>
export type LogEntryInput = z.infer<typeof logEntrySchema>
export type LogStampInput = z.infer<typeof logStampSchema>

const pin = z.string().regex(/^\d{4,8}$/, 'Use 4 to 8 digits.')

export const pinSchema = z.object({
  pin: pin.refine((value) => !isGuessablePin(value), 'That PIN is too easy to guess. Avoid repeated digits and runs such as 1234.'),
})

export const deviceSchema = z.object({
  name: z.string().trim().min(1, 'Name the device, such as Front counter tablet.').max(60, 'Keep the name under 60 characters.'),
  locationId: z.string().min(1, 'Choose a location.'),
})

export const unlockSchema = z.object({
  personId: z.string().min(1, 'Choose your name.'),
  pin,
})

export type DeviceInput = z.infer<typeof deviceSchema>

/** What Google sends back to the calendar connection's callback. Every part is optional: a refusal arrives as `error`. */
export const calendarCallbackSchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
})
