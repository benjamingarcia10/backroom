import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { HoursReport, ShiftSaved, ShiftSummary } from '../../src/shared/api.ts'
import { decimalHours } from '../../src/shared/schedule.ts'
import { database } from '../../src/worker/db/client.ts'
import { hoursReport } from '../../src/worker/schedule/hours.ts'
import { csvCell, hoursCsv } from '../../src/worker/schedule/hoursCsv.ts'
import { addPerson, call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

let manager: string | undefined
let staff: string | undefined
const staffId = 'per-staff@example.com'
let otherId = ''

const MAIN = 'loc-main'
const SIDE = 'loc-side'
const hour = (h: number, m = 0) => h * 60 + m

/**
 * The test business pays every two weeks from Monday 2026-01-05, so
 * 2031-03-10 to 2031-03-23 is one period, and its last day is a Sunday.
 */
const PERIOD = { start: '2031-03-10', end: '2031-03-23' }
const NEXT = { start: '2031-03-24', end: '2031-04-06' }

const post = (path: string, body: unknown, cookie = manager) => call(path, { method: 'POST', cookie, body })

async function add(fields: Record<string, unknown>): Promise<ShiftSummary> {
  const response = await post('/api/schedule/shifts', { locationId: MAIN, personId: staffId, starts: hour(9), ends: hour(17), ...fields })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as ShiftSaved).shift
}

async function publish(weekStart: string, locationId = MAIN) {
  expect((await post('/api/schedule/weeks/publish', { locationId, weekStart })).status).toBe(200)
}

async function hours(query: string, cookie = manager): Promise<HoursReport> {
  const response = await call(`/api/hours?${query}`, { cookie })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
  return response.json()
}

const minutesOf = (report: HoursReport, personId: string) => report.people.find((entry) => entry.personId === personId)?.minutes ?? 0

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  otherId = await addPerson('other@example.com', 'staff')
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0), ('loc-side', 'Riverside', 1)").run()

  // Week one of the period, published: 8 h and 4 h 30 min for staff, 6 h for the other person at the second location.
  await add({ date: '2031-03-10' })
  await add({ date: '2031-03-12', starts: hour(12), ends: hour(16, 30) })
  await add({ locationId: SIDE, personId: otherId, date: '2031-03-11', starts: hour(10), ends: hour(16) })
  await publish('2031-03-10')
  await publish('2031-03-10', SIDE)

  // Week two, published, with a shift on the period's last day that ends after midnight: 7 h.
  await add({ date: '2031-03-23', starts: hour(20), ends: hour(3) })
  await publish('2031-03-17')

  // The week after, in the next period, left as a draft.
  await add({ date: '2031-03-25' })
  await add({ personId: otherId, date: '2031-03-26' })
})

describe('the hours report', () => {
  it('adds up published shifts per person, with the shifts under each total', async () => {
    const report = await hours('date=2031-03-16')
    expect(report.period).toEqual(PERIOD)
    expect(report.locationId).toBeNull()
    expect(report.people.map((entry) => entry.personId)).toEqual([otherId, staffId])
    expect(minutesOf(report, staffId)).toBe(hour(8) + hour(4, 30) + hour(7))
    expect(minutesOf(report, otherId)).toBe(hour(6))
    expect(report.minutes).toBe(hour(25, 30))
    for (const entry of report.people) {
      expect(entry.minutes).toBe(entry.shifts.reduce((sum, row) => sum + row.minutes, 0))
    }
    expect(report.people[1]?.shifts.map((row) => row.date)).toEqual(['2031-03-10', '2031-03-12', '2031-03-23'])
  })

  it('counts a shift that ends after midnight once, in the period of the day it starts', async () => {
    const late = (await hours(`date=${PERIOD.end}`)).people.find((entry) => entry.personId === staffId)?.shifts.at(-1)
    expect(late).toMatchObject({ date: '2031-03-23', starts: hour(20), ends: hour(3), minutes: hour(7) })
    const next = await hours(`date=${NEXT.start}`)
    expect(next.period).toEqual(NEXT)
    expect(next.people).toEqual([])
  })

  it('leaves out draft shifts, and tells a manager which draft weeks it left out', async () => {
    const next = await hours(`date=${NEXT.start}`)
    expect(next.minutes).toBe(0)
    expect(next.draftWeeks).toEqual([{ locationId: MAIN, weekStart: '2031-03-24', shifts: 2 }])
    expect((await hours('date=2031-03-16')).draftWeeks).toEqual([])

    const seen = await hours(`date=${NEXT.start}`, staff)
    expect(seen.people).toEqual([])
    expect(seen.draftWeeks).toEqual([])
  })

  it('counts a draft week once it is published', async () => {
    await publish('2031-03-24')
    const next = await hours(`date=${NEXT.start}`)
    expect(next.draftWeeks).toEqual([])
    expect(next.minutes).toBe(hour(16))
  })

  it('narrows to one location', async () => {
    const side = await hours(`date=2031-03-16&location=${SIDE}`)
    expect(side.locationId).toBe(SIDE)
    expect(side.people.map((entry) => [entry.personId, entry.minutes])).toEqual([[otherId, hour(6)]])
  })

  it('counts the real time worked over a daylight saving night', async () => {
    // Clocks in the business time zone go back an hour early on 2031-11-02.
    await add({ date: '2031-11-01', starts: hour(22), ends: hour(6) })
    await publish('2031-10-27')
    const report = await hours('date=2031-11-01')
    expect(report.people[0]?.shifts[0]?.minutes).toBe(hour(9))
  })
})

describe('an edited shift', () => {
  it('changes the total by the edited amount', async () => {
    const before = await hours('date=2031-03-16')
    const shift = before.people.find((entry) => entry.personId === staffId)?.shifts[0]
    if (!shift) throw new Error('no shift to edit')
    const response = await call(`/api/schedule/shifts/${shift.id}`, {
      method: 'PUT',
      cookie: manager,
      body: { version: shift.version, personId: staffId, date: shift.date, starts: shift.starts, ends: hour(18, 15), note: null },
    })
    expect(response.status).toBe(200)
    const after = await hours('date=2031-03-16')
    expect(minutesOf(after, staffId) - minutesOf(before, staffId)).toBe(hour(1, 15))
    expect(after.minutes - before.minutes).toBe(hour(1, 15))
  })

  it('moves its hours to the person it is given to', async () => {
    const before = await hours('date=2031-03-16')
    const shift = before.people.find((entry) => entry.personId === staffId)?.shifts[1]
    if (!shift) throw new Error('no shift to reassign')
    const response = await call(`/api/schedule/shifts/${shift.id}`, {
      method: 'PUT',
      cookie: manager,
      body: { version: shift.version, personId: otherId, date: shift.date, starts: shift.starts, ends: shift.ends, note: null },
    })
    expect(response.status).toBe(200)
    const after = await hours('date=2031-03-16')
    expect(minutesOf(after, staffId)).toBe(minutesOf(before, staffId) - shift.minutes)
    expect(minutesOf(after, otherId)).toBe(minutesOf(before, otherId) + shift.minutes)
    expect(after.minutes).toBe(before.minutes)
  })
})

describe('a change of pay period', () => {
  it('moves the boundaries and counts no shift twice', async () => {
    const biweekly = await hours('date=2031-03-16')
    await env.DB.prepare("UPDATE business SET pay_period = 'semimonthly', pay_period_anchor = NULL").run()
    try {
      const first = await hours('date=2031-03-12')
      const second = await hours('date=2031-03-27')
      expect(first.period).toEqual({ start: '2031-03-01', end: '2031-03-15' })
      expect(second.period).toEqual({ start: '2031-03-16', end: '2031-03-31' })
      const ids = [...first.people, ...second.people].flatMap((entry) => entry.shifts.map((row) => row.id))
      expect(new Set(ids).size).toBe(ids.length)
      // The second half of the month also holds the week of 2031-03-24, which the two-week period did not.
      expect(first.minutes + second.minutes).toBe(biweekly.minutes + hour(16))
    } finally {
      await env.DB.prepare("UPDATE business SET pay_period = 'biweekly', pay_period_anchor = '2026-01-05'").run()
    }
  })
})

describe('a request the report cannot answer', () => {
  const refusal = async (path: string, cookie = manager) => {
    const response = await call(path, { cookie })
    return { status: response.status, code: await errorCode(response) }
  }

  it.each(['/api/hours', '/api/hours/export'])('%s refuses a date that is not a real day, instead of falling back to today', async (route) => {
    for (const date of ['2031-3-16', '2031-02-30', 'soon', '']) {
      expect(await refusal(`${route}?date=${date}`), date).toEqual({ status: 400, code: 'invalid' })
    }
  })

  it.each(['/api/hours', '/api/hours/export'])('%s answers 404 for a location or a person that does not exist', async (route) => {
    expect(await refusal(`${route}?date=2031-03-16&location=loc-gone`)).toEqual({ status: 404, code: 'not_found' })
    expect(await refusal(`${route}?date=2031-03-16&person=per-gone`)).toEqual({ status: 404, code: 'not_found' })
    expect(await refusal(`${route}?date=2031-03-16&location=`)).toEqual({ status: 400, code: 'invalid' })
  })

  it('refuses a period with more shifts than one report reads, rather than showing short totals', async () => {
    const query = { period: PERIOD, locationId: null, includeDrafts: true }
    const full = await hoursReport(database(env), query, 'America/Chicago')
    expect(full.ok).toBe(true)
    const shifts = full.ok ? full.value.report.people.reduce((sum, entry) => sum + entry.shifts.length, 0) : 0

    const exact = await hoursReport(database(env), { ...query, limit: shifts }, 'America/Chicago')
    expect(exact.ok, 'a period exactly at the limit is whole').toBe(true)
    const over = await hoursReport(database(env), { ...query, limit: shifts - 1 }, 'America/Chicago')
    expect(over).toMatchObject({ ok: false, refusal: { status: 422, code: 'too_many_shifts' } })
  })
})

describe('who sees whose hours', () => {
  it('gives staff their own hours only', async () => {
    const own = await hours('date=2031-03-16', staff)
    expect(own.people.map((entry) => entry.personId)).toEqual([staffId])
    expect((await hours(`date=2031-03-16&person=${staffId}`, staff)).people.map((entry) => entry.personId)).toEqual([staffId])
  })

  it("refuses staff another person's hours", async () => {
    const response = await call(`/api/hours?date=2031-03-16&person=${otherId}`, { cookie: staff })
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('forbidden')
  })

  it('refuses staff the export', async () => {
    expect((await call('/api/hours/export?date=2031-03-16', { cookie: staff })).status).toBe(403)
  })

  it("lets a manager read one person's hours", async () => {
    const report = await hours(`date=2031-03-16&person=${otherId}`)
    expect(report.people.map((entry) => entry.personId)).toEqual([otherId])
  })
})

describe('the CSV export', () => {
  it('has one row per shift and one total row per person, with the page totals', async () => {
    const report = await hours('date=2031-03-16')
    const response = await call('/api/hours/export?date=2031-03-16', { cookie: manager })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="hours-2031-03-10-to-2031-03-23.csv"')

    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(Array.from(bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const lines = new TextDecoder().decode(bytes).trimEnd().split('\r\n')
    expect(lines[0]).toBe('Person,Date,Start,End,Hours,Location')
    const rows = lines.slice(1).map((line) => line.split(','))
    const shiftRows = rows.filter((row) => row[1] !== 'Total')
    expect(shiftRows).toHaveLength(report.people.reduce((sum, entry) => sum + entry.shifts.length, 0))
    for (const entry of report.people) {
      expect(rows).toContainEqual([entry.displayName, 'Total', '', '', decimalHours(entry.minutes), ''])
    }
    expect(shiftRows).toContainEqual(['staff', '2031-03-23', '20:00', '03:00', '7.00', 'Main Street'])
  })
})

describe('a CSV cell', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('Lark, Priya')).toBe('"Lark, Priya"')
    expect(csvCell('the "early" one')).toBe('"the ""early"" one"')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell('Teo Marsh')).toBe('Teo Marsh')
  })

  it('quotes semicolons, which a spreadsheet set to a semicolon separator splits on', () => {
    expect(csvCell('Lark; Priya')).toBe('"Lark; Priya"')
  })

  it('never starts with a formula', () => {
    for (const start of ['=', '+', '-', '@', '\t']) expect(csvCell(`${start}1+1`)).toBe(`'${start}1+1`)
    expect(csvCell('=HYPERLINK("http://example.com","x")')).toBe('"\'=HYPERLINK(""http://example.com"",""x"")"')
  })

  it('never starts with a full-width formula character, which some spreadsheets read as its plain form', () => {
    for (const start of ['\uFF1D', '\uFF0B', '\uFF0D', '\uFF20']) expect(csvCell(`${start}1+1`)).toBe(`'${start}1+1`)
  })

  it('writes hours as a decimal with two places', () => {
    expect(decimalHours(hour(7, 30))).toBe('7.50')
    expect(decimalHours(20)).toBe('0.33')
    expect(decimalHours(0)).toBe('0.00')
  })

  it("keeps a person's total from their minutes, not from the rounded rows", () => {
    const third = { id: 'x', personId: 'p', date: '2031-01-01', starts: 0, ends: 20, note: null, version: 1, locationId: 'l', minutes: 20 }
    const csv = hoursCsv(
      {
        period: { start: '2031-01-01', end: '2031-01-14' },
        locationId: null,
        minutes: 60,
        draftWeeks: [],
        people: [{ personId: 'p', displayName: '@risky', minutes: 60, shifts: [third, { ...third, id: 'y' }, { ...third, id: 'z' }] }],
      },
      new Map([['l', 'Main Street']]),
    )
    expect(csv.startsWith('﻿')).toBe(true)
    expect(csv).toContain("'@risky,2031-01-01,00:00,00:20,0.33,Main Street")
    expect(csv).toContain("'@risky,Total,,,1.00,")
  })
})

describe('the period query', () => {
  it('reads shifts by date through an index, not by scanning the table', async () => {
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT shift.* FROM shift INNER JOIN schedule_week ON shift.week_id = schedule_week.id
       WHERE schedule_week.state = 'published' AND shift.date BETWEEN ? AND ? ORDER BY shift.date, shift.starts`,
    )
      .bind(PERIOD.start, PERIOD.end)
      .all<{ detail: string }>()
    const details = plan.results.map((row) => row.detail)
    expect(details.some((detail) => /SEARCH shift USING INDEX shift_date_idx/.test(detail)), details.join('\n')).toBe(true)
    expect(details.some((detail) => /^SCAN shift\b/.test(detail)), details.join('\n')).toBe(false)
  })
})
