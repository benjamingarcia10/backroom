/**
 * An example converter, not part of the app. It turns ONE block-style
 * schedule layout into Backroom's standard import file, on your own
 * computer, and sends nothing anywhere. Copy it and adapt it when your
 * sheet looks different. Backroom's importer never sees this layout.
 *
 * The layout it reads, from a CSV export of one sheet tab:
 *
 *   - a year in a cell near the top, such as 2025;
 *   - a row with a month name, such as November, starting each month;
 *   - one block of rows per day: the block's first row has the date as
 *     M/D in the first column and the weekday in the second; every row of
 *     the block has a person's name in the third column, a time range such
 *     as 10:15-3:30 (12-hour, no am or pm) in the fourth and hours in the
 *     fifth; a blank row ends the day;
 *   - more columns of free-text notes, which are ignored.
 *
 * Month sections may come out of order, and the year may roll over. Each
 * section takes the year that puts it nearest the section before it, so
 * December then January moves to the next year, and November after
 * December stays in the same one. The sections and their years are printed
 * so you can check them.
 *
 *   node scripts/examples/sheet-to-csv.ts schedule-tab.csv --out import.csv
 *
 * Options, with columns counted from 1: --date-column 1, --name-column 3,
 * --times-column 4, --hours-column 5, --year 2025 (instead of the cell),
 * --location "Main Street" (written on every row).
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCsv } from '../../src/shared/importFormat.ts'

export interface ConvertOptions {
  /** Columns counted from 0. */
  dateColumn: number
  nameColumn: number
  timesColumn: number
  hoursColumn: number | null
  year: number | null
  location: string | null
}

export const DEFAULT_OPTIONS: ConvertOptions = { dateColumn: 0, nameColumn: 2, timesColumn: 3, hoursColumn: 4, year: null, location: null }

export interface Converted {
  csv: string
  shifts: number
  /** Rows that could not be read, numbered as the spreadsheet numbers them. */
  problems: Array<{ row: number; message: string }>
  /** Rows whose hours column disagrees with the times. They are still written. */
  warnings: Array<{ row: number; message: string }>
  sections: Array<{ row: number; month: string; year: number }>
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const YEAR = /^(19|20)\d{2}$/
const MONTH_DAY = /^(\d{1,2})\/(\d{1,2})$/
const RANGE = /^\s*(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2})(?::(\d{2}))?\s*$/

const monthIn = (cells: string[]) => {
  for (const cell of cells) {
    const index = MONTHS.indexOf(cell.trim().toLowerCase())
    if (index !== -1) return index + 1
  }
  return null
}

/** The year that puts `month` nearest the month before it, at most six months either way. */
function nearestYear(month: number, previous: { year: number; month: number }): number {
  const options = [previous.year - 1, previous.year, previous.year + 1]
  const distance = (year: number) => Math.abs(year * 12 + month - (previous.year * 12 + previous.month))
  return options.reduce((best, year) => (distance(year) < distance(best) ? year : best))
}

const pad = (value: number) => String(value).padStart(2, '0')
const csvCell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value)

/** Hours between two 12-hour times with no am or pm, the end being the first time after the start. */
function spanHours(match: RegExpExecArray): number {
  const start = (Number(match[1]) % 12) * 60 + Number(match[2] ?? 0)
  const end = (Number(match[3]) % 12) * 60 + Number(match[4] ?? 0)
  return ((end - start + 720) % 720 || 720) / 60
}

export function convertSheet(text: string, options: ConvertOptions = DEFAULT_OPTIONS): Converted {
  const records = parseCsv(text)
  const cell = (cells: string[], index: number | null) => (index === null ? '' : (cells[index] ?? '').trim())
  const out: string[][] = []
  const problems: Converted['problems'] = []
  const warnings: Converted['warnings'] = []
  const sections: Converted['sections'] = []

  let year = options.year
  let current: { year: number; month: number } | null = null
  let day: string | null = null

  records.forEach((cells, index) => {
    const row = index + 1
    const blank = cells.every((value) => value.trim() === '')
    if (blank) {
      day = null
      return
    }
    if (year === null) {
      const found = cells.map((value) => value.trim()).find((value) => YEAR.test(value))
      if (found) year = Number(found)
    }
    const dateCell = cell(cells, options.dateColumn)
    const others = cells.filter((_, column) => column !== options.nameColumn)
    const monthRow = MONTH_DAY.test(dateCell) || RANGE.test(cell(cells, options.timesColumn)) ? null : monthIn(others)
    if (monthRow !== null) {
      if (year === null) {
        problems.push({ row, message: 'A month starts before any year. Add the year with --year.' })
        return
      }
      const sectionYear: number = current ? nearestYear(monthRow, current) : year
      current = { year: sectionYear, month: monthRow }
      sections.push({ row, month: MONTHS[monthRow - 1] ?? '', year: sectionYear })
      day = null
      return
    }

    const date = MONTH_DAY.exec(dateCell)
    if (date) {
      const month = Number(date[1])
      const dayOfMonth = Number(date[2])
      const anchor = current ?? (year === null ? null : { year, month })
      if (!anchor) {
        problems.push({ row, message: `“${dateCell}” has no year. Add the year with --year.` })
        day = null
        return
      }
      const dateYear = nearestYear(month, anchor)
      const iso = `${dateYear}-${pad(month)}-${pad(dayOfMonth)}`
      const real = new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso
      if (!real || month < 1 || month > 12) {
        problems.push({ row, message: `“${dateCell}” is not a real date.` })
        day = null
        return
      }
      day = iso
    }
    if (day === null) return

    const name = cell(cells, options.nameColumn)
    const times = cell(cells, options.timesColumn)
    if (name === '' && times === '') return
    const range = RANGE.exec(times)
    if (name === '' || !range) {
      problems.push({ row, message: name === '' ? `A time “${times}” with no name.` : `“${times}” for ${name} is not a time range it can read.` })
      return
    }
    const hours = cell(cells, options.hoursColumn)
    if (hours !== '' && Number.isFinite(Number(hours)) && Math.abs(Number(hours) - spanHours(range)) > 0.01) {
      warnings.push({ row, message: `${name}: the sheet says ${hours} hours, the times say ${spanHours(range)}.` })
    }
    const start = range[2] === undefined ? range[1] : `${range[1]}:${range[2]}`
    const end = range[4] === undefined ? range[3] : `${range[3]}:${range[4]}`
    out.push([day, name, start ?? '', end ?? '', options.location ?? '', ''])
  })

  const csv = [['date', 'person', 'start', 'end', 'location', 'note'], ...out].map((line) => line.map(csvCell).join(',')).join('\n')
  return { csv: `${csv}\n`, shifts: out.length, problems, warnings, sections }
}

function numberFlag(args: string[], name: string): number | undefined {
  const index = args.indexOf(`--${name}`)
  if (index === -1) return undefined
  const value = Number(args[index + 1])
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} needs a whole number of 1 or more.`)
  return value
}

function textFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

async function main(args: string[]) {
  const input = args.find((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'))
  if (!input) {
    console.error('Usage: node scripts/examples/sheet-to-csv.ts <sheet-tab.csv> [--out import.csv] [--year 2025] [--location "Main Street"]')
    process.exit(2)
  }
  const column = (name: string, fallback: number | null) => {
    const value = numberFlag(args, name)
    return value === undefined ? fallback : value - 1
  }
  const options: ConvertOptions = {
    dateColumn: column('date-column', DEFAULT_OPTIONS.dateColumn) ?? 0,
    nameColumn: column('name-column', DEFAULT_OPTIONS.nameColumn) ?? 2,
    timesColumn: column('times-column', DEFAULT_OPTIONS.timesColumn) ?? 3,
    hoursColumn: column('hours-column', DEFAULT_OPTIONS.hoursColumn),
    year: numberFlag(args, 'year') ?? null,
    location: textFlag(args, 'location') ?? null,
  }
  const result = convertSheet(await readFile(input, 'utf8'), options)
  const out = textFlag(args, 'out')
  if (out) await writeFile(out, result.csv)
  else process.stdout.write(result.csv)
  const log = out ? console.log : console.error
  for (const section of result.sections) log(`Row ${section.row}: ${section.month} ${section.year}`)
  for (const warning of result.warnings) log(`Row ${warning.row}: ${warning.message}`)
  for (const problem of result.problems) log(`Row ${problem.row}: not converted. ${problem.message}`)
  log(`${result.shifts} shifts written${out ? ` to ${out}` : ''}. ${result.problems.length} rows not converted.`)
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  await main(process.argv.slice(2))
}
