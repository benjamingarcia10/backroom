import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ApiError, MyShiftsResponse, ScheduleWeekResponse, ShiftSaved } from '../../src/shared/api.ts'
import { addDays } from '../../src/shared/time.ts'
import { nextWeekState } from '../../src/worker/schedule/week.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

let manager: string | undefined
let staff: string | undefined
let staffId = ''
let otherId = ''

const MAIN = 'loc-main'
const SIDE = 'loc-side'
/** A Monday, and the business week starts on Monday. */
const WEEK = '2031-03-03'
const hour = (h: number, m = 0) => h * 60 + m

const post = (path: string, body: unknown, cookie = manager) => call(path, { method: 'POST', cookie, body })
const put = (path: string, body: unknown, cookie = manager) => call(path, { method: 'PUT', cookie, body })
const week = async (weekStart: string, cookie = manager, location = MAIN): Promise<ScheduleWeekResponse> =>
  (await call(`/api/schedule/week?location=${location}&date=${weekStart}`, { cookie })).json()

async function add(fields: Record<string, unknown>) {
  const response = await post('/api/schedule/shifts', { locationId: MAIN, personId: staffId, starts: hour(9), ends: hour(17), ...fields })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as ShiftSaved).shift
}

const publish = (weekStart: string, cookie = manager, locationId = MAIN) =>
  post('/api/schedule/weeks/publish', { locationId, weekStart }, cookie)

const conflictsOf = async (response: Response) => ((await response.json()) as ApiError).error.conflicts ?? []

const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())?.n

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  staffId = 'per-staff@example.com'
  otherId = await addPerson('other@example.com', 'staff')
  await env.DB.batch([
    env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0), ('loc-side', 'Riverside', 1)"),
    env.DB.prepare(
      `INSERT INTO special_day (id, location_id, date, label, opens, closes) VALUES
        ('sd-closed', NULL, '2031-04-10', 'Closed for inventory', NULL, NULL),
        ('sd-open-here', 'loc-side', '2031-04-10', 'Open for pick-up', 600, 840),
        ('sd-short', 'loc-main', '2031-04-18', 'Holiday hours', 600, 840)`,
    ),
  ])
})

describe('nextWeekState', () => {
  it('publishes a draft, and has nowhere to take a published week', () => {
    expect(nextWeekState('draft', 'publish')).toBe('published')
    expect(nextWeekState('published', 'publish')).toBeNull()
  })
})

describe('a week', () => {
  it('that nobody has touched reads as an empty draft that starts on the business week start', async () => {
    const empty = await week('2031-03-06')
    expect(empty).toMatchObject({ locationId: MAIN, weekStart: WEEK, state: 'draft', publishedAt: null, shifts: [] })
    expect(empty.people.map((person) => person.id)).toEqual(expect.arrayContaining([staffId, otherId]))
  })

  it('needs a real location and a real date', async () => {
    expect((await call('/api/schedule/week?location=nowhere&date=2031-03-03', { cookie: manager })).status).toBe(404)
    expect((await call('/api/schedule/week?location=loc-main&date=soon', { cookie: manager })).status).toBe(400)
    expect((await call('/api/schedule/week', { cookie: manager })).status).toBe(400)
  })
})

describe('a draft week', () => {
  it('shows its shifts to a manager and nothing to staff', async () => {
    const shift = await add({ date: '2031-03-04' })
    expect(shift).toMatchObject({ personId: staffId, date: '2031-03-04', starts: 540, ends: 1020, note: null, version: 1 })

    expect((await week(WEEK)).shifts).toEqual([shift])
    const seen = await week(WEEK, staff)
    expect(seen.state).toBe('draft')
    expect(seen.shifts).toEqual([])

    const mine: MyShiftsResponse = await (await call('/api/schedule/mine?from=2031-03-01', { cookie: staff })).json()
    expect(mine.shifts).toEqual([])
  })
})

describe('publishing', () => {
  it('shows the week to staff, and is refused for staff', async () => {
    expect((await publish(WEEK, staff)).status).toBe(403)
    const response = await publish(WEEK)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ state: 'published' })

    const seen = await week(WEEK, staff)
    expect(seen.state).toBe('published')
    expect(seen.publishedAt).toEqual(expect.any(String))
    expect(seen.shifts).toHaveLength(1)

    const mine: MyShiftsResponse = await (await call('/api/schedule/mine?from=2031-03-01', { cookie: staff })).json()
    expect(mine.shifts).toMatchObject([{ date: '2031-03-04', locationId: MAIN }])
  })

  it('answers my shifts for a month I name, past or future, and only that month', async () => {
    const mine = async (query: string) => call(`/api/schedule/mine?${query}`, { cookie: staff })
    const march: MyShiftsResponse = await (await mine('from=2031-03-01&to=2031-03-31')).json()
    expect(march.shifts.map((shift) => shift.date)).toEqual(['2031-03-04'])
    const april: MyShiftsResponse = await (await mine('from=2031-04-01&to=2031-04-30')).json()
    expect(april.shifts).toEqual([])
    expect((await mine('from=2031-03-31&to=2031-03-01')).status).toBe(400)
    expect((await mine('from=soon')).status).toBe(400)
    expect((await mine('from=2031-01-01&to=2031-12-31')).status).toBe(400)
    expect((await mine('to=2031-03-31')).status, 'a last day with no first day').toBe(400)
    expect((await mine('from=2031-03-01&to=2031-05-01')).status, '62 days, the most one read may span').toBe(200)
    expect((await mine('from=2031-03-01&to=2031-05-02')).status, '63 days').toBe(400)
  })

  it('a second time changes nothing', async () => {
    const before = await week(WEEK)
    const audits = (await auditActions()).filter((action) => action === 'schedule_week.published').length
    expect(audits).toBe(1)

    const again = await publish(WEEK)
    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ state: 'published' })

    const after = await week(WEEK)
    expect(after.publishedAt).toBe(before.publishedAt)
    expect(after.shifts).toEqual(before.shifts)
    expect((await auditActions()).filter((action) => action === 'schedule_week.published')).toHaveLength(1)
  })

  it('an empty week works too, and covers one location only', async () => {
    expect((await publish('2031-03-10')).status).toBe(200)
    expect((await week('2031-03-10')).state).toBe('published')
    expect((await week('2031-03-10', manager, SIDE)).state).toBe('draft')
    expect((await publish('2031-03-11')).status, 'a date that is not the first day of a week').toBe(400)
    expect((await publish('2031-03-10', manager, 'nowhere')).status).toBe(404)
  })

  it('makes a later edit show to staff at once', async () => {
    const [shift] = (await week(WEEK)).shifts
    const saved = await put(`/api/schedule/shifts/${shift?.id}`, { ...shift, ends: hour(18, 30) })
    expect(saved.status).toBe(200)
    expect((await week(WEEK, staff)).shifts).toMatchObject([{ ends: 1110, version: 2 }])
  })
})

describe('shift writes', () => {
  it('are refused for staff', async () => {
    const [shift] = (await week(WEEK)).shifts
    const fields = { locationId: MAIN, personId: staffId, date: '2031-03-05', starts: 540, ends: 600 }
    expect((await post('/api/schedule/shifts', fields, staff)).status).toBe(403)
    expect((await put(`/api/schedule/shifts/${shift?.id}`, { ...shift }, staff)).status).toBe(403)
    expect((await call(`/api/schedule/shifts/${shift?.id}?version=${shift?.version}`, { method: 'DELETE', cookie: staff })).status).toBe(403)
    expect((await post('/api/schedule/weeks/copy', { locationId: MAIN, weekStart: WEEK }, staff)).status).toBe(403)
    expect((await week(WEEK)).shifts).toHaveLength(1)
  })

  it('keep a shift that ends after midnight on the day it starts', async () => {
    const late = await add({ date: '2031-03-08', starts: hour(18), ends: hour(1), note: ' Closing ' })
    expect(late).toMatchObject({ date: '2031-03-08', starts: 1080, ends: 60, note: 'Closing' })
  })

  it('refuse a person who is not on the team, a missing location and a date outside the week', async () => {
    const gone = await addPerson('gone@example.com', 'staff', 'removed')
    const fields = { locationId: MAIN, date: '2031-03-05', starts: 540, ends: 600 }
    const removed = await post('/api/schedule/shifts', { ...fields, personId: gone })
    expect(removed.status).toBe(400)
    expect(((await removed.json()) as { error: { fields: Record<string, string> } }).error.fields).toHaveProperty('personId')
    expect((await post('/api/schedule/shifts', { ...fields, personId: 'nobody' })).status).toBe(400)
    expect((await post('/api/schedule/shifts', { ...fields, personId: staffId, locationId: 'nowhere' })).status).toBe(400)

    const [shift] = (await week(WEEK)).shifts
    const moved = await put(`/api/schedule/shifts/${shift?.id}`, { ...shift, date: '2031-03-12' })
    expect(moved.status).toBe(400)
    expect(await errorCode(moved)).toBe('invalid')
  })

  it('hold a second shift for the same person at the same time, at any location, until the manager overrides', async () => {
    const second = { locationId: SIDE, personId: staffId, date: '2031-03-04', starts: hour(17), ends: hour(20) }
    const clash = await post('/api/schedule/shifts', second)
    expect(clash.status).toBe(409)
    expect(await errorCode(clash)).toBe('conflicts')
    expect(await conflictsOf(clash)).toMatchObject([{ kind: 'double_booking', personId: staffId, other: { date: '2031-03-04', starts: 540, ends: 1110 } }])
    expect((await week(WEEK, manager, SIDE)).shifts).toEqual([])

    const kept = await post('/api/schedule/shifts', { ...second, override: true })
    expect(kept.status).toBe(201)
    const { shift: doubled } = (await kept.json()) as ShiftSaved
    expect((await week(WEEK, manager, SIDE)).conflicts).toMatchObject([{ kind: 'double_booking', shiftId: doubled.id }])
    expect((await week(WEEK)).conflicts).toMatchObject([{ kind: 'double_booking', other: { id: doubled.id } }])
    expect((await week(WEEK, staff)).conflicts, 'staff are not shown conflicts').toEqual([])
    const detail = await env.DB.prepare("SELECT detail FROM audit_event WHERE entity_id = ? AND action = 'shift.created'").bind(doubled.id).first<{ detail: string }>()
    expect(JSON.parse(detail?.detail ?? '{}')).toMatchObject({ overrode: ['double_booking'] })

    const moved = await put(`/api/schedule/shifts/${doubled.id}`, { ...doubled, starts: hour(16) })
    expect(moved.status, 'an edit that still overlaps').toBe(409)
    expect(await errorCode(moved)).toBe('conflicts')
    expect((await call(`/api/schedule/shifts/${doubled.id}?version=1`, { method: 'DELETE', cookie: manager })).status).toBe(200)

    const after = await post('/api/schedule/shifts', { locationId: SIDE, personId: staffId, date: '2031-03-04', starts: hour(18, 30), ends: hour(20) })
    expect(after.status).toBe(201)
    const someoneElse = await post('/api/schedule/shifts', { locationId: MAIN, personId: otherId, date: '2031-03-04', starts: hour(9), ends: hour(17) })
    expect(someoneElse.status).toBe(201)
  })

  it('refuse a day the location is closed, and allow a day with other hours', async () => {
    const closed = await post('/api/schedule/shifts', { locationId: MAIN, personId: staffId, date: '2031-04-10', starts: 540, ends: 600 })
    expect(closed.status).toBe(409)
    expect(await errorCode(closed)).toBe('closed')
    expect(((await closed.json()) as { error: { message: string } }).error.message).toContain('Closed for inventory')

    const ownEntry = await post('/api/schedule/shifts', { locationId: SIDE, personId: staffId, date: '2031-04-10', starts: 600, ends: 840 })
    expect(ownEntry.status, "the location's own entry replaces the closure for every location").toBe(201)
    const short = await post('/api/schedule/shifts', { locationId: MAIN, personId: staffId, date: '2031-04-18', starts: 600, ends: 840 })
    expect(short.status).toBe(201)

    expect((await week('2031-04-07')).specialDays).toEqual([{ date: '2031-04-10', label: 'Closed for inventory', opens: null, closes: null }])
    expect((await week('2031-04-14')).specialDays).toEqual([{ date: '2031-04-18', label: 'Holiday hours', opens: 600, closes: 840 }])
    expect((await week('2031-04-07', manager, SIDE)).specialDays).toEqual([{ date: '2031-04-10', label: 'Open for pick-up', opens: 600, closes: 840 }])
  })

  it('hold a shift on approved time off or outside availability, and name the reason', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES
          ('off-approved', ?1, '2031-07-08', '2031-07-09', 'approved'),
          ('off-pending', ?1, '2031-07-10', '2031-07-10', 'requested'),
          ('off-declined', ?1, '2031-07-11', '2031-07-11', 'declined'),
          ('off-cancelled', ?1, '2031-07-12', '2031-07-12', 'cancelled')`,
      ).bind(otherId),
      // 2031-07-07 is a Monday.
      env.DB.prepare("INSERT INTO availability_rule (person_id, weekday, kind, starts, ends) VALUES (?1, 1, 'unavailable', NULL, NULL), (?1, 0, 'window', 600, 900)").bind(otherId),
    ])
    const fields = { locationId: MAIN, personId: otherId, starts: hour(9), ends: hour(13) }

    const away = await post('/api/schedule/shifts', { ...fields, date: '2031-07-08' })
    expect(away.status).toBe(409)
    expect(((await away.clone().json()) as ApiError).error.message).toBe('other has approved time off, Jul 8 – 9.')
    expect(await conflictsOf(away)).toEqual([
      { kind: 'time_off', shiftId: expect.any(String), personId: otherId, timeOffId: 'off-approved', firstDay: '2031-07-08', lastDay: '2031-07-09' },
    ])

    const monday = await post('/api/schedule/shifts', { ...fields, date: '2031-07-07' })
    expect(monday.status).toBe(409)
    expect(await conflictsOf(monday)).toMatchObject([{ kind: 'availability', rule: { weekday: 1, kind: 'unavailable' } }])
    const sunday = await post('/api/schedule/shifts', { ...fields, date: '2031-07-13' })
    expect(await conflictsOf(sunday)).toMatchObject([{ kind: 'availability', rule: { weekday: 0, kind: 'window', starts: 600, ends: 900 } }])
    expect((await post('/api/schedule/shifts', { ...fields, date: '2031-07-13', starts: hour(10), ends: hour(15) })).status, 'inside the window').toBe(201)

    for (const date of ['2031-07-10', '2031-07-11', '2031-07-12']) {
      expect((await post('/api/schedule/shifts', { ...fields, date })).status, `only approved time off counts: ${date}`).toBe(201)
    }
    expect((await week('2031-07-07')).shifts.filter((shift) => shift.date === '2031-07-08')).toEqual([])

    const kept = await post('/api/schedule/shifts', { ...fields, date: '2031-07-08', override: true })
    expect(kept.status).toBe(201)
    const seen = await week('2031-07-07')
    expect(seen.conflicts).toMatchObject([{ kind: 'time_off', shiftId: ((await kept.json()) as ShiftSaved).shift.id }])
    expect(seen.timeOff).toEqual([{ id: 'off-approved', personId: otherId, firstDay: '2031-07-08', lastDay: '2031-07-09' }])
    expect(seen.availability).toEqual(expect.arrayContaining([{ personId: otherId, weekday: 1, kind: 'unavailable', starts: null, ends: null }]))
    const staffView = await week('2031-07-07', staff)
    expect([staffView.timeOff, staffView.availability, staffView.conflicts]).toEqual([[], [], []])
  })

  it('flag a night shift that runs into the first shift of the next week', async () => {
    // Sunday is the last day of one week and Monday the first of the next.
    const night = await add({ date: '2031-08-03', starts: hour(22), ends: hour(6) })
    const early = { locationId: MAIN, personId: staffId, date: '2031-08-04', starts: hour(5), ends: hour(9) }
    const clash = await post('/api/schedule/shifts', early)
    expect(clash.status).toBe(409)
    expect(await conflictsOf(clash)).toMatchObject([{ kind: 'double_booking', other: { id: night.id, date: '2031-08-03' } }])
    expect((await post('/api/schedule/shifts', { ...early, starts: hour(6) })).status, 'a shift that starts as the night shift ends').toBe(201)

    const kept = (await (await post('/api/schedule/shifts', { ...early, ends: hour(6), override: true })).json()) as ShiftSaved
    expect((await week('2031-07-28')).conflicts).toMatchObject([{ shiftId: night.id, other: { id: kept.shift.id } }])
    expect((await week('2031-08-04')).conflicts).toMatchObject([{ shiftId: kept.shift.id, other: { id: night.id } }])
  })

  it('need the version of the shift to remove', async () => {
    const shift = await add({ date: '2031-08-12' })
    for (const version of ['', '?version=', '?version=soon', '?version=1.5', '?version=0']) {
      const response = await call(`/api/schedule/shifts/${shift.id}${version}`, { method: 'DELETE', cookie: manager })
      expect(response.status, version).toBe(400)
      expect(await errorCode(response)).toBe('invalid')
    }
    expect((await week('2031-08-11')).shifts).toHaveLength(1)
  })

  it('record who did what', async () => {
    expect(await auditActions()).toEqual(expect.arrayContaining(['shift.created', 'shift.updated', 'schedule_week.published']))
  })
})

describe('two people editing one shift', () => {
  it('the second save is refused and changes nothing', async () => {
    const shift = await add({ date: '2031-05-06' })
    const first = await put(`/api/schedule/shifts/${shift.id}`, { ...shift, ends: hour(16) })
    expect(first.status).toBe(200)
    const audits = await count("SELECT count(*) AS n FROM audit_event WHERE action = 'shift.updated'")

    const second = await put(`/api/schedule/shifts/${shift.id}`, { ...shift, starts: hour(10) })
    expect(second.status).toBe(409)
    expect(await errorCode(second)).toBe('stale')
    expect(((await second.json()) as { error: { message: string } }).error.message).toMatch(/reload/i)

    const [current] = (await week('2031-05-05')).shifts
    expect(current).toMatchObject({ starts: 540, ends: 960, version: 2 })
    expect(await count("SELECT count(*) AS n FROM audit_event WHERE action = 'shift.updated'")).toBe(audits)

    const staleDelete = await call(`/api/schedule/shifts/${shift.id}?version=1`, { method: 'DELETE', cookie: manager })
    expect(staleDelete.status).toBe(409)
    expect((await week('2031-05-05')).shifts).toHaveLength(1)
  })

  it('a save with the current version goes through, and a removed shift answers 404', async () => {
    const [current] = (await week('2031-05-05')).shifts
    const removed = await call(`/api/schedule/shifts/${current?.id}?version=${current?.version}`, { method: 'DELETE', cookie: manager })
    expect(removed.status).toBe(200)
    expect((await week('2031-05-05')).shifts).toEqual([])
    expect((await put(`/api/schedule/shifts/${current?.id}`, { ...current })).status).toBe(404)
    expect(await auditActions()).toContain('shift.removed')
  })
})

describe('copying last week', () => {
  const SOURCE = '2031-06-02'
  const TARGET = '2031-06-09'
  const copy = (weekStart: string) => post('/api/schedule/weeks/copy', { locationId: MAIN, weekStart })

  it('copies every shift to the same weekday and leaves the week a draft', async () => {
    await add({ date: '2031-06-02' })
    await add({ date: '2031-06-04', starts: hour(18), ends: hour(1), note: 'Closing' })
    await add({ date: '2031-06-07', personId: otherId, starts: hour(8, 15), ends: hour(12) })
    await publish(SOURCE)

    const response = await copy(TARGET)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ copied: 3, skipped: 0, flagged: 0 })

    const target = await week(TARGET)
    expect(target.state).toBe('draft')
    expect(target.shifts.map(({ personId, date, starts, ends, note, version }) => ({ personId, date, starts, ends, note, version }))).toEqual([
      { personId: staffId, date: '2031-06-09', starts: 540, ends: 1020, note: null, version: 1 },
      { personId: staffId, date: '2031-06-11', starts: 1080, ends: 60, note: 'Closing', version: 1 },
      { personId: otherId, date: '2031-06-14', starts: 495, ends: 720, note: null, version: 1 },
    ])
    expect((await week(TARGET, staff)).shifts).toEqual([])
    expect(await auditActions()).toContain('schedule_week.copied')
  })

  it('is refused when the week already has shifts or last week has none', async () => {
    const full = await copy(TARGET)
    expect(full.status).toBe(409)
    expect(await errorCode(full)).toBe('not_empty')
    const nothing = await copy('2031-09-01')
    expect(nothing.status).toBe(409)
    expect(await errorCode(nothing)).toBe('nothing_to_copy')
  })

  it('leaves out a shift that would land on a closed day or belong to someone who has left', async () => {
    await add({ date: '2031-04-03', personId: otherId })
    await add({ date: '2031-04-02' })
    const leaving = await addPerson('leaving@example.com', 'staff')
    await add({ date: '2031-04-02', personId: leaving })
    await addPerson('leaving@example.com', 'staff', 'removed')

    const response = await copy('2031-04-07')
    expect(await response.json()).toEqual({ copied: 1, skipped: 2, flagged: 0 })
    expect((await week('2031-04-07')).shifts.filter((shift) => shift.date === '2031-04-09')).toHaveLength(1)
  })

  it('copies a shift that now conflicts, and says how many are marked', async () => {
    await add({ date: '2031-09-08' })
    await add({ date: '2031-09-09' })
    await add({ date: '2031-09-10', personId: otherId })
    await add({ date: '2031-09-11', personId: otherId })
    await env.DB.prepare("INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES ('off-copy', ?, '2031-09-15', '2031-09-15', 'approved')").bind(staffId).run()
    expect((await post('/api/schedule/shifts', { locationId: SIDE, personId: otherId, date: '2031-09-17', starts: hour(12), ends: hour(20) })).status).toBe(201)

    const response = await copy('2031-09-15')
    expect(await response.json()).toEqual({ copied: 4, skipped: 0, flagged: 2 })
    const copied = await week('2031-09-15')
    expect(copied.shifts).toHaveLength(4)
    expect(copied.conflicts.map((conflict) => [conflict.kind, copied.shifts.find((shift) => shift.id === conflict.shiftId)?.date])).toEqual([
      ['time_off', '2031-09-15'],
      ['double_booking', '2031-09-17'],
    ])
  })

  it('fills the week once when two managers copy at the same moment', async () => {
    for (const date of ['2031-10-06', '2031-10-07', '2031-10-08']) await add({ date })
    const answers = await Promise.all([copy('2031-10-13'), copy('2031-10-13')])
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 409])
    expect(await errorCode(answers.find((answer) => answer.status === 409) as Response)).toBe('not_empty')
    expect((await week('2031-10-13')).shifts).toHaveLength(3)
    expect(await count("SELECT count(*) AS n FROM audit_event WHERE action = 'schedule_week.copied' AND entity_id = 'loc-main_2031-10-13'")).toBe(1)
  })

  it('never fills a week that was published while the copy was on its way', async () => {
    for (const target of ['2031-11-10', '2031-11-24', '2031-12-08']) {
      await add({ date: addDays(target, -7) })
      const [copied, published] = await Promise.all([copy(target), publish(target)])
      expect(published.status).toBe(200)
      const order = await env.DB.prepare("SELECT action FROM audit_event WHERE entity_id = ? ORDER BY id").bind(`loc-main_${target}`).all<{ action: string }>()
      const actions = order.results.map((row) => row.action)
      if (copied.status === 200) {
        expect(actions, 'the copy landed in a draft, and the publish followed').toEqual(['schedule_week.copied', 'schedule_week.published'])
      } else {
        expect(await errorCode(copied)).toBe('published')
        expect(actions).toEqual(['schedule_week.published'])
        expect((await week(target)).shifts).toEqual([])
      }
    }
  })
})
