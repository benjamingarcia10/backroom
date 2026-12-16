import type { HoursReport } from '../../shared/api.ts'
import { decimalHours } from '../../shared/schedule.ts'
import { toTimeInput, type DateRange } from '../../shared/time.ts'

const HEADER = ['Person', 'Date', 'Start', 'End', 'Hours', 'Location']

/** A spreadsheet runs a cell that starts with one of these as a formula. Some read the full-width forms as the plain ones. */
const FORMULA_START = /^[=+\-@\t\r＝＋－＠]/

/**
 * One value, safe to open in a spreadsheet. A name such as `=HYPERLINK(...)`
 * gets a leading apostrophe so it shows as text and never runs.
 */
export function csvCell(value: string): string {
  const text = FORMULA_START.test(value) ? `'${value}` : value
  // A spreadsheet set to a semicolon separator, as many European ones are, splits on `;`.
  return /[",;\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/**
 * One row per shift and one total row per person. The total comes from the
 * minutes, not from the rounded rows above it, so it matches the page.
 */
export function hoursCsv(report: HoursReport, locationNames: ReadonlyMap<string, string>): string {
  const rows: string[][] = [HEADER]
  for (const entry of report.people) {
    for (const shift of entry.shifts) {
      rows.push([
        entry.displayName,
        shift.date,
        toTimeInput(shift.starts),
        toTimeInput(shift.ends),
        decimalHours(shift.minutes),
        locationNames.get(shift.locationId) ?? '',
      ])
    }
    rows.push([entry.displayName, 'Total', '', '', decimalHours(entry.minutes), ''])
  }
  // The byte order mark tells a spreadsheet the file is UTF-8, so accented names survive.
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

export function hoursCsvName(period: DateRange): string {
  return `hours-${period.start}-to-${period.end}.csv`
}
