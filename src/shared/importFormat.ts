/**
 * The one file format the schedule importer understands: one row per shift
 * with a date, a person, a start and an end, and an optional location and
 * note. The owner maps their own columns onto these fields; nothing here
 * knows any particular spreadsheet. The page and the Worker share this file,
 * and the Worker reads every row again with the same functions.
 */
import { z } from 'zod'
import { isIsoDate, type IsoDate, type Minutes } from './time.ts'

/** The column names of the standard file, in order. A header with one of these names maps itself. */
export const STANDARD_COLUMNS = ['date', 'person', 'start', 'end', 'location', 'note'] as const

/** Where each field comes from: a column index, or null when the file has no such column. `times` is one cell holding start and end. */
export const IMPORT_FIELDS = ['date', 'person', 'start', 'end', 'times', 'location', 'note'] as const
export type ImportField = (typeof IMPORT_FIELDS)[number]
export type ImportMapping = Record<ImportField, number | null>

export const MAX_IMPORT_BYTES = 2_000_000
export const MAX_IMPORT_ROWS = 5_000
/** Rows per request, for the preview and the import alike. Keeps each request well inside the free plan's CPU and row-write limits. */
export const IMPORT_CHUNK_ROWS = 40
export const MAX_IMPORT_COLUMNS = 50
export const MAX_CELL = 500

export const DEFAULT_MORNING_FROM = 7

/** One shift as the standard format describes it, after reading. */
export const importRowSchema = z
  .object({
    date: z.string().refine(isIsoDate, 'Enter a real date.'),
    person: z.string().trim().min(1, 'Enter who worked.').max(120, 'Keep a name under 120 characters.'),
    starts: z.number().int().min(0).max(1439),
    ends: z.number().int().min(0).max(1439),
    location: z.string().trim().max(120).nullable(),
    note: z.string().trim().max(200, 'Keep a note under 200 characters.').nullable(),
  })
  .refine((row) => row.starts !== row.ends, { path: ['ends'], message: 'The end must differ from the start.' })
export type ImportRow = z.infer<typeof importRowSchema>

export interface ImportOptions {
  /** The year for dates written without one, such as `3/5`. Null when the file has years. */
  year: number | null
  /** True when `5/3` means 5 March. */
  dayFirst: boolean
  /** A start hour with no am or pm is the morning from this hour through 11, and the afternoon below it. */
  morningFrom: number
  /** The location for rows with no location of their own. */
  locationId: string | null
}

const column = z.number().int().min(0).max(MAX_IMPORT_COLUMNS - 1).nullable()

export const importMappingSchema = z
  .object({ date: column, person: column, start: column, end: column, times: column, location: column, note: column })
  .superRefine((mapping, context) => {
    if (mapping.date === null) context.addIssue({ code: 'custom', path: ['date'], message: 'Choose the column with the date.' })
    if (mapping.person === null) context.addIssue({ code: 'custom', path: ['person'], message: 'Choose the column with the person.' })
    const both = mapping.start !== null && mapping.end !== null
    if (mapping.times === null && !both) {
      context.addIssue({ code: 'custom', path: ['start'], message: 'Choose a start and an end column, or one column with both times.' })
    }
  })

export const importOptionsSchema = z.object({
  year: z.number().int().min(1990, 'Enter a year from 1990.').max(2100, 'Enter a year before 2100.').nullable(),
  dayFirst: z.boolean(),
  morningFrom: z.number().int().min(1).max(12),
  locationId: z.string().min(1).nullable(),
})

const choiceMap = z
  .record(z.string().max(MAX_CELL), z.string().min(1).nullable())
  .refine((choices) => Object.keys(choices).length <= 1000, 'Too many choices.')

/** What the owner decided for names and locations the app could not match: an id, or null to skip those rows. */
export const importChoicesSchema = z.object({ people: choiceMap, locations: choiceMap })
export type ImportChoices = z.infer<typeof importChoicesSchema>

/** One request of a preview or an import: some rows of the file as written, with how to read them. */
export const importChunkSchema = z.object({
  mapping: importMappingSchema,
  options: importOptionsSchema,
  choices: importChoicesSchema,
  rows: z
    .array(
      z.object({
        // Blank rows keep their numbers, so a line can sit past the row cap.
        line: z.number().int().min(2).max(1_000_000),
        cells: z.array(z.string().max(MAX_CELL, 'A cell is too long.')).max(MAX_IMPORT_COLUMNS),
      }),
    )
    .min(1)
    .max(IMPORT_CHUNK_ROWS),
})
export type ImportChunkInput = z.infer<typeof importChunkSchema>

// ---- The CSV itself ---------------------------------------------------------

function delimiterOf(text: string): string {
  const firstLine = text.slice(0, text.search(/\r|\n|$/))
  const counts = [',', ';', '\t'].map((mark) => [mark, firstLine.split(mark).length] as const)
  return counts.reduce((best, next) => (next[1] > best[1] ? next : best))[0]
}

/**
 * The records of a CSV file as written: quoted cells, doubled quotes, line
 * breaks inside quotes, CRLF and a byte order mark. Commas, semicolons or
 * tabs, whichever the first line uses most. Values are never interpreted, so
 * a cell that starts with `=` stays text.
 */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const mark = delimiterOf(text)
  const records: string[][] = []
  let record: string[] = []
  let cell = ''
  let quoted = false
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else quoted = false
      } else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === mark) {
      record.push(cell)
      cell = ''
    } else if (char === '\n' || char === '\r') {
      record.push(cell)
      records.push(record)
      record = []
      cell = ''
      if (char === '\r' && text[index + 1] === '\n') index += 1
    } else cell += char
    index += 1
  }
  if (cell !== '' || record.length > 0) {
    record.push(cell)
    records.push(record)
  }
  return records
}

export const isBlankRecord = (cells: readonly string[]) => cells.every((cell) => cell.trim() === '')

/** Maps each header that is a standard column name, ignoring case and spaces. */
export function autoMapping(header: readonly string[]): ImportMapping {
  const mapping: ImportMapping = { date: null, person: null, start: null, end: null, times: null, location: null, note: null }
  header.forEach((name, index) => {
    const key = name.trim().toLowerCase()
    if ((STANDARD_COLUMNS as readonly string[]).includes(key) && mapping[key as ImportField] === null) mapping[key as ImportField] = index
  })
  return mapping
}

// ---- Times ------------------------------------------------------------------

type Read<Value> = ({ ok: true } & Value) | { ok: false; problem: string }

interface Clock {
  /** Minutes from midnight when the text says which half of the day; otherwise the 12-hour reading, before noon. */
  minutes: Minutes
  fixed: boolean
}

const TWELVE_HOURS = 720
const DAY = 1440
const CLOCK = /^(\d{1,2})(?:[:.](\d{2}))?\s*(a|am|a\.m\.|p|pm|p\.m\.)?$/i
const FOUR_DIGITS = /^(\d{2})(\d{2})$/

function readClock(raw: string): Clock | null {
  const text = raw.trim().toLowerCase()
  if (text === 'noon') return { minutes: 12 * 60, fixed: true }
  if (text === 'midnight') return { minutes: 0, fixed: true }
  const digits = FOUR_DIGITS.exec(text)
  if (digits) {
    const hour = Number(digits[1])
    const minute = Number(digits[2])
    return hour < 24 && minute < 60 ? { minutes: hour * 60 + minute, fixed: true } : null
  }
  const match = CLOCK.exec(text)
  if (!match) return null
  const hour = Number(match[1])
  const minute = match[2] === undefined ? 0 : Number(match[2])
  if (hour > 23 || minute > 59) return null
  const marker = match[3]?.[0]
  if (marker) {
    if (hour < 1 || hour > 12) return null
    return { minutes: (hour % 12) * 60 + minute + (marker === 'p' ? TWELVE_HOURS : 0), fixed: true }
  }
  // 13 and above, 0, or a leading zero can only be the 24-hour clock.
  if (hour > 12 || hour === 0 || (match[1] ?? '').startsWith('0')) return { minutes: hour * 60 + minute, fixed: true }
  return { minutes: (hour % 12) * 60 + minute, fixed: false }
}

const forward = (from: Minutes, to: Minutes) => (to - from + DAY) % DAY

/** Of the two readings of a 12-hour time, the one that comes first after `from`. */
function after(from: Minutes, clock: Clock): Minutes {
  if (clock.fixed) return clock.minutes
  const [morning, evening] = [clock.minutes, clock.minutes + TWELVE_HOURS]
  const gap = (candidate: Minutes) => forward(from, candidate) || DAY
  return gap(morning) <= gap(evening) ? morning : evening
}

/** Of the two readings, the one that comes last before `to`. */
function before(to: Minutes, clock: Clock): Minutes {
  if (clock.fixed) return clock.minutes
  const [morning, evening] = [clock.minutes, clock.minutes + TWELVE_HOURS]
  const gap = (candidate: Minutes) => forward(candidate, to) || DAY
  return gap(morning) <= gap(evening) ? morning : evening
}

/** The rule for a start with no am or pm and nothing to anchor it: morning from `morningFrom` to 11, noon at 12, afternoon below. */
function bareStart(clock: Clock, morningFrom: number): Minutes {
  const hour = Math.floor(clock.minutes / 60)
  // A bare 12 is stored as hour 0, its before-noon reading.
  if (hour === 0) return clock.minutes + TWELVE_HOURS
  return hour >= morningFrom ? clock.minutes : clock.minutes + TWELVE_HOURS
}

const RANGE = /\s*(?:-|–|—|\bto\b)\s*/i

/**
 * A shift's start and end from one cell (`2-7`, `10:15-3:30`, `2pm-7pm`) or
 * two (`14:00`, `7:00 PM`). An end at or before the start is the next day.
 * When neither side says am or pm, the start follows `morningFrom` and the
 * end is the first time after the start that the clock shows it. When one
 * side says, the other is read next to it.
 */
export function readTimes(startText: string, endText: string | null, morningFrom: number): Read<{ starts: Minutes; ends: Minutes }> {
  const parts = endText === null ? startText.trim().split(RANGE) : [startText, endText]
  if (parts.length !== 2 || parts.some((part) => part.trim() === '')) {
    return { ok: false, problem: endText === null ? `“${startText}” is not a start and end time.` : 'A start or end time is missing.' }
  }
  const [startClock, endClock] = parts.map(readClock)
  if (!startClock || !endClock) return { ok: false, problem: `“${endText === null ? startText.trim() : parts.join(' – ')}” is not a time it can read.` }
  let starts: Minutes
  let ends: Minutes
  if (startClock.fixed || !endClock.fixed) {
    starts = startClock.fixed ? startClock.minutes : bareStart(startClock, morningFrom)
    ends = after(starts, endClock)
  } else {
    ends = endClock.minutes
    starts = before(ends, startClock)
  }
  if (starts === ends) return { ok: false, problem: 'The start and end are the same time.' }
  return { ok: true, starts, ends }
}

// ---- Dates ------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const WEEKDAY_PREFIX = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i
const ISO = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/
const NUMERIC = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/
const MONTH_FIRST = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i
const DAY_FIRST = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?,?(?:\s+(\d{4}))?$/i

const monthOf = (name: string) => {
  const index = MONTHS.indexOf(name.slice(0, 3).toLowerCase())
  return index === -1 || name.length < 3 ? null : index + 1
}

function isoOf(year: number, month: number, day: number): IsoDate | null {
  const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return isIsoDate(date) ? date : null
}

/** A date written as `2026-03-05`, `3/5/2026`, `3/5/26`, `3/5`, `Mar 5, 2026` or `5 March`. Day first when `dayFirst`. A missing year takes `year`. */
export function readDate(raw: string, options: Pick<ImportOptions, 'year' | 'dayFirst'>): Read<{ date: IsoDate }> {
  const text = raw.trim().replace(WEEKDAY_PREFIX, '')
  const unreadable = { ok: false as const, problem: `“${raw.trim()}” is not a date it can read.` }
  if (text === '') return { ok: false, problem: 'The date is empty.' }
  let year: number | null
  let month: number | null
  let day: number
  let match = ISO.exec(text)
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  else if ((match = NUMERIC.exec(text))) {
    const [first, second] = [Number(match[1]), Number(match[2])]
    ;[month, day] = options.dayFirst ? [second, first] : [first, second]
    year = match[3] === undefined ? null : match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3])
  } else if ((match = MONTH_FIRST.exec(text))) {
    ;[month, day, year] = [monthOf(match[1] ?? ''), Number(match[2]), match[3] ? Number(match[3]) : null]
  } else if ((match = DAY_FIRST.exec(text))) {
    ;[day, month, year] = [Number(match[1]), monthOf(match[2] ?? ''), match[3] ? Number(match[3]) : null]
  } else return unreadable
  if (month === null) return unreadable
  if (year === null) {
    if (options.year === null) return { ok: false, problem: `“${raw.trim()}” has no year. Choose the year in the options.` }
    year = options.year
  }
  const date = isoOf(year, month, day)
  return date ? { ok: true, date } : unreadable
}

// ---- A whole row ------------------------------------------------------------

const cellAt = (cells: readonly string[], index: number | null) => (index === null ? '' : (cells[index] ?? '').trim())
const collapse = (value: string) => value.replace(/\s+/g, ' ').trim()

/** One row of the file read through the mapping: the standard row, or every problem it has. Nothing is guessed. */
export function readRow(cells: readonly string[], mapping: ImportMapping, options: ImportOptions): { ok: true; row: ImportRow } | { ok: false; problems: string[] } {
  const problems: string[] = []
  const date = readDate(cellAt(cells, mapping.date), options)
  if (!date.ok) problems.push(date.problem)
  const person = collapse(cellAt(cells, mapping.person))
  if (person === '') problems.push('The person is empty.')
  const times =
    mapping.times !== null && cellAt(cells, mapping.times) !== ''
      ? readTimes(cellAt(cells, mapping.times), null, options.morningFrom)
      : readTimes(cellAt(cells, mapping.start), cellAt(cells, mapping.end), options.morningFrom)
  if (!times.ok) problems.push(times.problem)
  if (!date.ok || !times.ok || person === '') return { ok: false, problems }
  const parsed = importRowSchema.safeParse({
    date: date.date,
    person,
    starts: times.starts,
    ends: times.ends,
    location: collapse(cellAt(cells, mapping.location)) || null,
    note: collapse(cellAt(cells, mapping.note)) || null,
  })
  return parsed.success ? { ok: true, row: parsed.data } : { ok: false, problems: parsed.error.issues.map((issue) => issue.message) }
}

/** How names and location names are compared once an exact match fails: case and spacing do not count. */
export const looseKey = (value: string) => collapse(value).toLowerCase()

/** The sentence the preview shows for the rule above, so the owner can see how `2-7` was read. */
const span = (from: number, to: number) => (from === to ? `${from}` : `${from} to ${to}`)

export function morningRule(morningFrom: number): string {
  const parts = [
    morningFrom <= 11 ? `${span(morningFrom, 11)} is the morning` : null,
    '12 is noon',
    morningFrom >= 2 ? `${span(1, morningFrom - 1)} is the afternoon` : null,
  ].filter(Boolean)
  const list = parts.length === 3 ? `${parts[0]}, ${parts[1]} and ${parts[2]}` : parts.join(' and ')
  return `When a time has no am or pm, a start of ${list}. The end is the first time after the start.`
}
