import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { LogDayResponse, LogEntrySaved, LogFieldSaved, LogFieldView, LogTodayResponse, LogTrendResponse } from '../../src/shared/api.ts'
import { MAX_LOG_TIMES } from '../../src/shared/log.ts'
import { MODULES } from '../../src/shared/modules.ts'
import { addDays, todayIn, zonedInstant } from '../../src/shared/time.ts'
import { addPerson, call, cookieFor, errorCode, migrate, seedBusiness, signIn } from './support.ts'

const MAIN = 'loc-main'
const SIDE = 'loc-side'
const today = todayIn('America/Chicago')
const staffId = 'per-staff@example.com'
const otherId = 'per-other@example.com'
/** A moment early today in the business time zone, so it is never in the future. */
const earlyToday = (seconds: number) => new Date(zonedInstant(today, 0, 'America/Chicago').getTime() + seconds * 1000).toISOString()

let manager: string | undefined
let staff: string | undefined
let other: string | undefined
let off: string | undefined

async function addField(body: Record<string, unknown>): Promise<LogFieldView> {
  const response = await call('/api/log/fields', { method: 'POST', cookie: manager, body })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as LogFieldSaved).field
}

const put = (body: Record<string, unknown>, cookie: string | undefined) =>
  call('/api/log/entries', { method: 'PUT', cookie, body: { locationId: MAIN, date: today, ...body } })

const stamp = (fieldId: string, at: string, cookie = staff) =>
  call('/api/log/stamps', { method: 'POST', cookie, body: { fieldId, locationId: MAIN, date: today, at } })

const unstamp = (fieldId: string, at: string, cookie = staff, place: Record<string, unknown> = {}) =>
  call('/api/log/stamps', { method: 'DELETE', cookie, body: { fieldId, locationId: MAIN, date: today, at, ...place } })

const read = async <T>(path: string, cookie: string | undefined): Promise<T> => {
  const response = await call(path, { cookie })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
  return response.json()
}

async function shift(id: string, personId: string, date: string, locationId = MAIN, starts = 540, ends = 1020) {
  const weekId = `${locationId}_${date}`
  await env.DB.batch([
    env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start, state) VALUES (?, ?, ?, 'published') ON CONFLICT DO NOTHING").bind(weekId, locationId, date),
    env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, ?, ?)').bind(id, weekId, personId, date, starts, ends),
  ])
}

async function rowCounts() {
  const row = await env.DB.prepare('SELECT (SELECT count(*) FROM log_entry) AS entries, (SELECT count(*) FROM audit_event) AS audits').first<{ entries: number; audits: number }>()
  return row
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  await addPerson('other@example.com', 'staff')
  other = (await signIn('other@example.com')).cookie ?? undefined
  await addPerson('off@example.com', 'staff')
  off = (await signIn('off@example.com')).cookie ?? undefined
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0), ('loc-side', 'Riverside', 1)").run()
  await shift('shift-staff', staffId, today, MAIN, 0, 1439)
  await shift('shift-other', otherId, today, MAIN, 600, 1200)
})

describe('the shift log on Today', () => {
  it('shows the active fields and the places the person works today', async () => {
    const count = await addField({ label: 'Visitors', kind: 'number', min: 0 })
    const log = await read<LogTodayResponse>('/api/log/today', staff)
    expect(log.date).toBe(today)
    expect(log.fields.map((field) => field.id)).toContain(count.id)
    expect(log.places).toEqual([{ locationId: MAIN, name: 'Main Street', canWrite: true, shifts: [{ starts: 0, ends: 1439 }] }])
  })

  it('lists no place for someone with no shift today, and their write is refused', async () => {
    const field = await addField({ label: 'Off note', kind: 'text' })
    const log = await read<LogTodayResponse>('/api/log/today', off)
    expect(log.places).toEqual([])
    const response = await put({ fieldId: field.id, value: 'Hello' }, off)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('not_on_shift')
  })

  it('writes nothing when it is read', async () => {
    const before = await rowCounts()
    await read<LogTodayResponse>('/api/log/today', staff)
    await read<LogTodayResponse>('/api/log/today', manager)
    expect(await rowCounts()).toEqual(before)
  })

  it('saves a value once: the same value again changes and records nothing', async () => {
    const field = await addField({ label: 'Saved once', kind: 'number' })
    expect((await put({ fieldId: field.id, value: 7 }, staff)).status).toBe(200)
    const before = await rowCounts()
    expect((await put({ fieldId: field.id, value: 7 }, staff)).status).toBe(200)
    expect(await rowCounts()).toEqual(before)
    const log = await read<LogTodayResponse>('/api/log/today', staff)
    expect(log.entries.find((entry) => entry.fieldId === field.id)).toMatchObject({ personId: staffId, value: 7, updatedByName: null })
  })
})

describe('whose entry it is', () => {
  it('refuses staff writing another person’s entry', async () => {
    const field = await addField({ label: 'Theirs', kind: 'number' })
    expect((await put({ fieldId: field.id, value: 3 }, other)).status).toBe(200)
    const response = await put({ fieldId: field.id, value: 99, personId: otherId }, staff)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('not_yours')
    const day = await read<LogDayResponse>(`/api/log/day?date=${today}`, manager)
    const theirs = day.rows.find((row) => row.personId === otherId)?.entries.find((entry) => entry.fieldId === field.id)
    expect(theirs?.value).toBe(3)
  })

  it('lets a manager correct a staff entry, and says who did', async () => {
    const field = await addField({ label: 'Corrected', kind: 'number' })
    await put({ fieldId: field.id, value: 3 }, staff)
    const response = await put({ fieldId: field.id, value: 4, personId: staffId }, manager)
    expect(response.status).toBe(200)
    expect(((await response.json()) as LogEntrySaved).entry).toMatchObject({ personId: staffId, value: 4, updatedByName: 'manager' })
  })

  it('refuses a location where the person has no shift', async () => {
    const field = await addField({ label: 'Elsewhere', kind: 'number' })
    const response = await call('/api/log/entries', { method: 'PUT', cookie: staff, body: { fieldId: field.id, locationId: SIDE, date: today, value: 1 } })
    expect(response.status).toBe(403)
  })

  it('refuses a day after the shift’s grace has passed', async () => {
    const field = await addField({ label: 'Last week', kind: 'number' })
    const lastWeek = addDays(today, -7)
    await shift('shift-staff-old', staffId, lastWeek)
    const response = await put({ fieldId: field.id, value: 1, date: lastWeek }, staff)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('not_on_shift')
  })
})

describe('a times field', () => {
  it('adds one moment per tap, kept in order, and a repeated tap only once', async () => {
    const field = await addField({ label: 'Arrivals', kind: 'times' })
    for (const at of [earlyToday(15), earlyToday(9.5), earlyToday(12), earlyToday(12)]) {
      expect((await stamp(field.id, at)).status).toBe(200)
    }
    const response = await stamp(field.id, earlyToday(10))
    expect(((await response.json()) as LogEntrySaved).entry?.value).toEqual([
      earlyToday(9.5),
      earlyToday(10),
      earlyToday(12),
      earlyToday(15),
    ])
  })

  it('refuses a tap on a field of another kind', async () => {
    const field = await addField({ label: 'Not times', kind: 'number' })
    expect((await stamp(field.id, earlyToday(15))).status).toBe(400)
  })

  it('refuses a tap from staff not on shift', async () => {
    const field = await addField({ label: 'Off taps', kind: 'times' })
    expect((await stamp(field.id, earlyToday(15), off)).status).toBe(403)
  })

  it('takes one moment off and leaves the others; taking it off again changes and records nothing', async () => {
    const field = await addField({ label: 'Departures', kind: 'times' })
    for (const at of [earlyToday(9), earlyToday(10), earlyToday(11)]) await stamp(field.id, at)
    const removed = await unstamp(field.id, earlyToday(10))
    expect(removed.status).toBe(200)
    expect(((await removed.json()) as LogEntrySaved).entry?.value).toEqual([earlyToday(9), earlyToday(11)])

    const before = await rowCounts()
    const again = await unstamp(field.id, earlyToday(10))
    expect(again.status).toBe(200)
    expect(((await again.json()) as LogEntrySaved).entry?.value).toEqual([earlyToday(9), earlyToday(11)])
    expect(await rowCounts(), 'a second removal writes and audits nothing').toEqual(before)
    expect((await unstamp(field.id, earlyToday(24))).status, 'a moment never there is also fine').toBe(200)
    expect(await rowCounts()).toEqual(before)
  })

  it('clears the entry when its last moment is taken off, unless the field is required', async () => {
    const optional = await addField({ label: 'Optional moments', kind: 'times' })
    await stamp(optional.id, earlyToday(9))
    const cleared = await unstamp(optional.id, earlyToday(9))
    expect(((await cleared.json()) as LogEntrySaved).entry).toBeNull()
    expect(await env.DB.prepare('SELECT count(*) AS n FROM log_entry WHERE field_id = ?').bind(optional.id).first('n')).toBe(0)

    const required = await addField({ label: 'Required moments', kind: 'times', required: true })
    await stamp(required.id, earlyToday(9))
    const refusedLast = await unstamp(required.id, earlyToday(9))
    expect(refusedLast.status).toBe(400)
    const log = await read<LogTodayResponse>('/api/log/today', staff)
    expect(log.entries.find((entry) => entry.fieldId === required.id)?.value).toEqual([earlyToday(9)])
  })

  it('refuses a removal from another person’s entry, an archived field, and a day the person may not work', async () => {
    const field = await addField({ label: 'Guarded moments', kind: 'times' })
    const at = earlyToday(9)
    await env.DB.prepare('INSERT INTO log_entry (id, field_id, date, person_id, location_id, value, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('entry-other-moments', field.id, today, otherId, MAIN, JSON.stringify([earlyToday(9)]), otherId)
      .run()
    const theirs = await unstamp(field.id, at, staff, { personId: otherId })
    expect(theirs.status).toBe(403)
    expect(await errorCode(theirs)).toBe('not_yours')

    const lastWeek = addDays(today, -7)
    await shift('shift-staff-unstamp-old', staffId, lastWeek)
    const late = await unstamp(field.id, at, staff, { date: lastWeek })
    expect(late.status).toBe(403)
    expect(await errorCode(late)).toBe('not_on_shift')

    await stamp(field.id, at)
    await call(`/api/log/fields/${field.id}/archived`, { method: 'PUT', cookie: manager, body: { archived: true } })
    const archived = await unstamp(field.id, at)
    expect(archived.status).toBe(409)
    expect(await errorCode(archived)).toBe('archived')
    const day = await read<LogDayResponse>(`/api/log/day?date=${today}`, manager)
    for (const personId of [staffId, otherId]) {
      expect(day.rows.find((row) => row.personId === personId)?.entries.find((entry) => entry.fieldId === field.id)?.value).toEqual([earlyToday(9)])
    }
  })

  it('refuses a moment from a day before the entry’s, and takes one after midnight for the day before', async () => {
    const field = await addField({ label: 'Same day moments', kind: 'times' })
    const lastNight = new Date(zonedInstant(today, 0, 'America/Chicago').getTime() - 60_000).toISOString()
    const earlier = await stamp(field.id, lastNight)
    expect(earlier.status).toBe(400)
    expect(await errorCode(earlier)).toBe('invalid')
    expect(await env.DB.prepare('SELECT count(*) AS n FROM log_entry WHERE field_id = ?').bind(field.id).first('n')).toBe(0)

    const stampOn = (date: string, at: string) => call('/api/log/stamps', { method: 'POST', cookie: manager, body: { fieldId: field.id, locationId: MAIN, date, at } })
    expect((await stampOn(addDays(today, -1), earlyToday(1))).status, 'a closing shift past midnight').toBe(200)
    expect((await stampOn(addDays(today, -2), earlyToday(1))).status, 'two days after the entry').toBe(400)
  })

  it('takes only one of two taps that arrive together for the last free place in the list', async () => {
    const field = await addField({ label: 'Nearly full moments', kind: 'times' })
    const stored = Array.from({ length: MAX_LOG_TIMES - 1 }, (_, index) => earlyToday(index))
    await env.DB.prepare('INSERT INTO log_entry (id, field_id, date, person_id, location_id, value, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('entry-nearly-full', field.id, today, staffId, MAIN, JSON.stringify(stored), staffId)
      .run()
    const answers = await Promise.all([stamp(field.id, earlyToday(100)), stamp(field.id, earlyToday(101))])
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 400])
    const full = answers.find((answer) => answer.status === 400)
    expect(await errorCode(full!)).toBe('invalid')
    const value = await env.DB.prepare('SELECT value FROM log_entry WHERE id = ?').bind('entry-nearly-full').first<string>('value')
    expect(JSON.parse(value!)).toHaveLength(MAX_LOG_TIMES)
  })

  it('refuses a whole list of times on the entries route, so every change to times is one moment', async () => {
    const field = await addField({ label: 'Listed moments', kind: 'times' })
    for (const value of [[earlyToday(9)], null]) {
      const response = await put({ fieldId: field.id, value }, staff)
      expect(response.status).toBe(400)
      expect(await errorCode(response)).toBe('invalid')
    }
    expect(await env.DB.prepare('SELECT count(*) AS n FROM log_entry WHERE field_id = ?').bind(field.id).first('n')).toBe(0)
  })
})

describe('changing a field', () => {
  it('archiving keeps its past entries in the day view, and takes it off Today', async () => {
    const field = await addField({ label: 'To archive', kind: 'number' })
    await put({ fieldId: field.id, value: 12 }, staff)
    const archive = await call(`/api/log/fields/${field.id}/archived`, { method: 'PUT', cookie: manager, body: { archived: true } })
    expect(archive.status).toBe(200)

    const log = await read<LogTodayResponse>('/api/log/today', staff)
    expect(log.fields.map((entry) => entry.id)).not.toContain(field.id)
    const day = await read<LogDayResponse>(`/api/log/day?date=${today}`, manager)
    expect(day.fields.find((entry) => entry.id === field.id)).toMatchObject({ label: 'To archive', archived: true })
    expect(day.rows.find((row) => row.personId === staffId)?.entries.find((entry) => entry.fieldId === field.id)?.value).toBe(12)

    const write = await put({ fieldId: field.id, value: 13 }, staff)
    expect(write.status).toBe(409)
    expect(await errorCode(write)).toBe('archived')
  })

  it('renaming shows past entries under the new name, and the kind cannot change', async () => {
    const field = await addField({ label: 'Old name', kind: 'number' })
    await put({ fieldId: field.id, value: 5 }, staff)
    const rename = await call(`/api/log/fields/${field.id}`, { method: 'PUT', cookie: manager, body: { label: 'New name', kind: 'text', required: false } })
    expect(rename.status).toBe(200)
    expect(((await rename.json()) as LogFieldSaved).field).toMatchObject({ label: 'New name', kind: 'number' })
    const day = await read<LogDayResponse>(`/api/log/day?date=${today}`, manager)
    expect(day.fields.find((entry) => entry.id === field.id)?.label).toBe('New name')
    expect(day.rows.find((row) => row.personId === staffId)?.entries.find((entry) => entry.fieldId === field.id)?.value).toBe(5)
  })

  it('a narrower range leaves values recorded before it as they were', async () => {
    const field = await addField({ label: 'Narrowed', kind: 'number' })
    await put({ fieldId: field.id, value: 50 }, staff)
    await call(`/api/log/fields/${field.id}`, { method: 'PUT', cookie: manager, body: { label: 'Narrowed', max: 10 } })
    const day = await read<LogDayResponse>(`/api/log/day?date=${today}`, manager)
    expect(day.rows.find((row) => row.personId === staffId)?.entries.find((entry) => entry.fieldId === field.id)?.value).toBe(50)
  })

  it('reorders the active fields', async () => {
    const { fields } = await read<{ fields: LogFieldView[] }>('/api/log/fields', manager)
    const active = fields.filter((field) => !field.archived).map((field) => field.id)
    const reversed = active.toReversed()
    const response = await call('/api/log/field-order', { method: 'PUT', cookie: manager, body: { ids: reversed } })
    expect(response.status).toBe(200)
    const after = await read<{ fields: LogFieldView[] }>('/api/log/fields', manager)
    expect(after.fields.filter((field) => !field.archived).map((field) => field.id)).toEqual(reversed)
  })
})

describe('the manager’s day view', () => {
  it('shows each shift’s entries under its person', async () => {
    const field = await addField({ label: 'Per person', kind: 'number' })
    await put({ fieldId: field.id, value: 1 }, staff)
    await put({ fieldId: field.id, value: 2 }, other)
    const day = await read<LogDayResponse>(`/api/log/day?date=${today}`, manager)
    const rows = day.rows.map((row) => ({ person: row.personId, shifts: row.shifts.length, value: row.entries.find((entry) => entry.fieldId === field.id)?.value }))
    expect(rows).toEqual([
      { person: staffId, shifts: 1, value: 1 },
      { person: otherId, shifts: 1, value: 2 },
    ])
  })

  it('is refused to staff', async () => {
    expect((await call(`/api/log/day?date=${today}`, { cookie: staff })).status).toBe(403)
  })
})

describe('a number field’s trend', () => {
  it('totals each day’s entries over the range', async () => {
    const field = await addField({ label: 'Trend count', kind: 'number' })
    const start = addDays(today, -29)
    await env.DB.batch(
      [0, 1, 1, 3].map((offset, index) =>
        env.DB.prepare("INSERT INTO log_entry (id, field_id, date, person_id, location_id, value) VALUES (?, ?, ?, ?, 'loc-main', ?)").bind(
          `trend-${index}`,
          field.id,
          addDays(start, offset),
          index === 2 ? otherId : staffId,
          String(10 + index),
        ),
      ),
    )
    const trend = await read<LogTrendResponse>(`/api/log/trend?fieldId=${field.id}&from=${start}&to=${today}`, manager)
    expect(trend.points).toEqual([
      { date: start, total: 10, entries: 1 },
      { date: addDays(start, 1), total: 23, entries: 2 },
      { date: addDays(start, 3), total: 13, entries: 1 },
    ])
  })

  it('is only for number fields', async () => {
    const field = await addField({ label: 'Trend note', kind: 'text' })
    const response = await call(`/api/log/trend?fieldId=${field.id}&from=${addDays(today, -29)}&to=${today}`, { cookie: manager })
    expect(response.status).toBe(400)
  })
})

describe('with the shift log switched off', () => {
  it('answers 404 for its routes', async () => {
    await seedBusiness(MODULES.filter((id) => id !== 'shift_log'))
    try {
      const response = await call('/api/log/today', { cookie: staff })
      expect(response.status).toBe(404)
      expect(await errorCode(response)).toBe('module_off')
    } finally {
      await seedBusiness()
    }
  })
})
