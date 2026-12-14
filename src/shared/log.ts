import { z } from 'zod'

/**
 * The kinds of field a business can put in its shift log. Every rule about a
 * kind lives in `LOG_KINDS`: what it is called, whether it takes a range, and
 * which values it accepts. The Worker checks each entry with `parseLogValue`
 * and the page checks with the same function before it sends anything.
 */
export const LOG_FIELD_KINDS = ['number', 'text', 'yes_no', 'times'] as const
export type LogFieldKind = (typeof LOG_FIELD_KINDS)[number]

/** A stored value: a number, a note, yes or no, or UTC timestamps in order. */
export type LogValue = number | string | boolean | string[]

export interface LogFieldRules {
  kind: LogFieldKind
  required: boolean
  min: number | null
  max: number | null
}

export const MAX_LOG_TEXT = 500
export const MAX_LOG_TIMES = 48
export const MAX_LOG_FIELDS = 40
export const MAX_TREND_DAYS = 366
export const TREND_DAYS = 30

export const NOT_A_NUMBER = 'Enter a number, such as 12 or 4.5.'
export const REQUIRED_VALUE = 'This one is required, so it cannot be left empty.'
export const TIMES_ONE_AT_A_TIME = 'Times are added and taken off one at a time.'

const plain = (value: number) => String(Number(value.toFixed(4)))

function numberSchema({ min, max }: LogFieldRules) {
  const range =
    min !== null && max !== null ? `Enter a number from ${plain(min)} to ${plain(max)}.` : min !== null ? `Enter ${plain(min)} or more.` : `Enter ${plain(max ?? 0)} or less.`
  let schema = z.number({ error: NOT_A_NUMBER })
  if (min !== null) schema = schema.refine((value) => value >= min, range)
  if (max !== null) schema = schema.refine((value) => value <= max, range)
  return schema
}

const instant = z.iso.datetime({ error: 'Each time must be a moment, such as 2026-03-08T15:04:00Z.' }).transform((value) => new Date(value).toISOString())

interface LogKind {
  label: string
  /** One line for the person defining a field. */
  description: string
  /** Whether a lowest and highest value apply. */
  ranged: boolean
  /** The values a filled-in field of this kind accepts. */
  value: (field: LogFieldRules) => z.ZodType<LogValue>
}

export const LOG_KINDS: Record<LogFieldKind, LogKind> = {
  number: {
    label: 'Number',
    description: 'A count or an amount, with an optional lowest and highest value.',
    ranged: true,
    value: numberSchema,
  },
  text: {
    label: 'Text',
    description: 'A short note in the person’s own words.',
    ranged: false,
    value: () => z.string({ error: 'Write a note.' }).trim().max(MAX_LOG_TEXT, `Keep this under ${MAX_LOG_TEXT} characters.`),
  },
  yes_no: {
    label: 'Yes or no',
    description: 'A question answered yes or no.',
    ranged: false,
    value: () => z.boolean({ error: 'Choose yes or no.' }),
  },
  times: {
    label: 'Times',
    description: 'A list of times, each added with one tap when something happens.',
    ranged: false,
    value: () =>
      z
        .array(instant, { error: 'Send the times as a list.' })
        .max(MAX_LOG_TIMES, `Keep this under ${MAX_LOG_TIMES} times.`)
        .transform((times) => [...new Set(times)].toSorted()),
  },
}

const isEmpty = (raw: unknown) =>
  raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '') || (Array.isArray(raw) && raw.length === 0)

export type ParsedLogValue = { ok: true; value: LogValue | null } | { ok: false; message: string }

/** Checks a value against its field. An empty value is null, which clears the entry, unless the field is required. */
export function parseLogValue(field: LogFieldRules, raw: unknown): ParsedLogValue {
  if (isEmpty(raw)) return field.required ? { ok: false, message: REQUIRED_VALUE } : { ok: true, value: null }
  const parsed = LOG_KINDS[field.kind].value(field).safeParse(raw)
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? NOT_A_NUMBER }
}

/** What a person typed in a number field: a number when it reads as one, otherwise the text, which the field then refuses. */
export function readNumberInput(typed: string): number | string {
  const trimmed = typed.trim()
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : trimmed
}
