import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ImportCommitResponse, ImportContextResponse, ImportPreviewResponse, ImportRowResult } from '../../src/shared/api.ts'
import { IMPORT_CHUNK_ROWS, type ImportChoices, type ImportMapping } from '../../src/shared/importFormat.ts'
import { addDays, todayIn, weekStartOf } from '../../src/shared/time.ts'
import { addPerson, call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

const MAIN = 'loc-main'
const SIDE = 'loc-side'
const TODAY = todayIn('America/Chicago')
/** Mondays, since the test business starts its week on Monday. */
const PAST_WEEK = addDays(weekStartOf(TODAY, 1), -70)
const NEXT_WEEK = addDays(weekStartOf(TODAY, 1), 14)
const MAPPING: ImportMapping = { date: 0, person: 1, start: null, end: null, times: 2, location: 3, note: 4 }
const NO_CHOICES: ImportChoices = { people: {}, locations: {} }

let owner = ''
let ana = ''
let former = ''

type Cells = [date: string, person: string, times: string, location?: string, note?: string]

function chunk(rows: Cells[], choices: ImportChoices = NO_CHOICES, firstLine = 2, mapping = MAPPING) {
  return {
    mapping,
    options: { year: null, dayFirst: false, morningFrom: 7, locationId: MAIN },
    choices,
    rows: rows.map((cells, index) => ({ line: firstLine + index, cells: [...cells] })),
  }
}

async function preview(rows: Cells[], choices?: ImportChoices, firstLine?: number) {
  const response = await call('/api/import/preview', { method: 'POST', cookie: owner, body: chunk(rows, choices, firstLine) })
  expect(response.status).toBe(200)
  return (await response.json()) as ImportPreviewResponse
}

async function commit(rows: Cells[], choices?: ImportChoices, firstLine?: number) {
  const response = await call('/api/import/commit', { method: 'POST', cookie: owner, body: chunk(rows, choices, firstLine) })
  expect(response.status).toBe(200)
  return (await response.json()) as ImportCommitResponse
}

const statuses = (rows: ImportRowResult[]) => rows.map((row) => row.status)
const shiftCount = async (personId: string) =>
  (await env.DB.prepare('SELECT count(*) AS n FROM shift WHERE person_id = ?').bind(personId).first<{ n: number }>())?.n ?? 0

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES (?1, 'Main Street', 0), (?2, 'Riverside', 1)").bind(MAIN, SIDE).run()
  owner = (await cookieFor('owner')) ?? ''
  ana = await addPerson('ana.reyes@example.com', 'staff')
  await env.DB.prepare("UPDATE person SET display_name = 'Ana Reyes' WHERE id = ?").bind(ana).run()
  former = await addPerson('lee.former@example.com', 'staff', 'removed')
  await env.DB.prepare("UPDATE person SET display_name = 'Lee Former' WHERE id = ?").bind(former).run()
})

describe('who may import', () => {
  it('lets only the owner read, preview or import', async () => {
    for (const role of ['staff', 'manager'] as const) {
      const cookie = await cookieFor(role)
      expect((await call('/api/import', { cookie })).status).toBe(403)
      const refused = await call('/api/import/commit', { method: 'POST', cookie, body: chunk([[PAST_WEEK, 'Ana Reyes', '9-5']]) })
      expect(refused.status).toBe(403)
    }
    const context: ImportContextResponse = await (await call('/api/import', { cookie: owner })).json()
    expect(context.people.map((each) => each.name)).toContain('Lee Former')
    expect(context.people.find((each) => each.id === former)?.state).toBe('removed')
  })

  it('refuses a part of a file over the size cap with a clear message', async () => {
    const huge = chunk(Array.from({ length: IMPORT_CHUNK_ROWS }, () => [PAST_WEEK, 'Ana Reyes', '9-5', 'x'.repeat(450), 'y'.repeat(450)] as Cells))
    huge.rows.forEach((row) => row.cells.push(...Array.from({ length: 8 }, () => 'z'.repeat(400))))
    const response = await call('/api/import/preview', { method: 'POST', cookie: owner, body: huge })
    expect(response.status).toBe(413)
    expect(await errorCode(response)).toBe('too_large')
  })

  it('refuses a default location that is not in Backroom, and writes nothing', async () => {
    const before = await shiftCount(ana)
    for (const route of ['/api/import/preview', '/api/import/commit']) {
      const body = { ...chunk([[addDays(PAST_WEEK, 2), 'Ana Reyes', '9-5']]), options: { year: null, dayFirst: false, morningFrom: 7, locationId: 'loc-nowhere' } }
      const response = await call(route, { method: 'POST', cookie: owner, body })
      expect(response.status).toBe(400)
      expect(await errorCode(response)).toBe('invalid')
    }
    expect(await shiftCount(ana)).toBe(before)
  })

  it('refuses more rows than one part may hold', async () => {
    const rows = Array.from({ length: IMPORT_CHUNK_ROWS + 1 }, () => [PAST_WEEK, 'Ana Reyes', '9-5'] as Cells)
    const response = await call('/api/import/preview', { method: 'POST', cookie: owner, body: chunk(rows) })
    expect(response.status).toBe(400)
  })
})

describe('the preview', () => {
  it('matches a name as written, then ignoring case and spaces, then by email, and waits for the owner on anything else', async () => {
    const day = addDays(PAST_WEEK, 1)
    const result = await preview([
      [day, 'Ana Reyes', '9-1'],
      [day, '  ana   REYES ', '2-5'],
      [day, 'ana.reyes@example.com', '6-8'],
      [day, 'A. Reyes', '9-5'],
    ])
    expect(result.people.map((match) => [match.value, match.how])).toEqual([
      ['Ana Reyes', 'exact'],
      ['ana REYES', 'loose'],
      ['ana.reyes@example.com', 'email'],
      ['A. Reyes', 'none'],
    ])
    expect(statuses(result.rows)).toEqual(['create', 'create', 'create', 'unmatched'])
    expect(result.rows[3]).toEqual({ line: 5, status: 'unmatched', person: 'A. Reyes', location: null })
  })

  it('lists unreadable values with their row number and reads 2-7 as two in the afternoon to seven', async () => {
    const day = addDays(PAST_WEEK, 2)
    const result = await preview([
      [day, 'Ana Reyes', '2-7'],
      [day, 'Ana Reyes', 'open-close'],
      ['someday', 'Ana Reyes', '9-5'],
    ])
    expect(result.rows[0]).toMatchObject({ line: 2, status: 'create', starts: 14 * 60, ends: 19 * 60 })
    expect(result.rows[1]).toMatchObject({ line: 3, status: 'unreadable' })
    expect(result.rows[2]).toMatchObject({ line: 4, status: 'unreadable' })
  })

  it('creates nothing', async () => {
    const before = await shiftCount(ana)
    await preview([[addDays(PAST_WEEK, 3), 'Ana Reyes', '9-5']])
    expect(await shiftCount(ana)).toBe(before)
  })

  it('lists a shift the file repeats as there already, pointing at the first row', async () => {
    const day = addDays(PAST_WEEK, 3)
    const result = await preview([
      [day, 'Ana Reyes', '9-5'],
      [day, 'Ana Reyes', '9:00-17:00'],
    ])
    expect(result.rows[1]).toEqual({ line: 3, status: 'exists', repeatOf: 2 })
  })
})

describe('importing', () => {
  it('maps three spellings of one name to one person, and a second import of the same rows creates nothing', async () => {
    const week = addDays(PAST_WEEK, 7)
    const rows: Cells[] = [
      [week, 'Sam P.', '9-5'],
      [addDays(week, 1), 'sam p', '9-5'],
      [addDays(week, 2), 'Samuel', '10:15-3:30'],
    ]
    const sam = await addPerson('sam.park@example.com', 'staff')
    const choices: ImportChoices = { people: { 'Sam P.': sam, 'sam p': sam, Samuel: sam }, locations: {} }
    const first = await commit(rows, choices)
    expect(first).toEqual({ created: 3, existing: 0, flagged: 0, notImported: 0, lands: { visible: 0, draft: 0, history: 3 } })
    expect(await shiftCount(sam)).toBe(3)

    const again = await preview(rows, choices)
    expect(statuses(again.rows)).toEqual(['exists', 'exists', 'exists'])
    expect(await commit(rows, choices)).toEqual({ created: 0, existing: 3, flagged: 0, notImported: 0, lands: { visible: 0, draft: 0, history: 0 } })
    expect(await shiftCount(sam)).toBe(3)
  })

  it('completes a part retried after a failure without duplicates', async () => {
    const week = addDays(PAST_WEEK, 14)
    const rows: Cells[] = Array.from({ length: 6 }, (_, index) => [addDays(week, index), 'Ana Reyes', '8-12'])
    await commit(rows.slice(0, 3))
    const retried = await commit(rows)
    expect(retried).toMatchObject({ created: 3, existing: 3 })
    const { n } = (await env.DB.prepare('SELECT count(*) AS n FROM shift WHERE person_id = ? AND date BETWEEN ? AND ?').bind(ana, week, addDays(week, 6)).first<{ n: number }>()) ?? { n: 0 }
    expect(n).toBe(6)
  })

  it('publishes a week that is over so its hours count, and leaves an upcoming week as a draft', async () => {
    const past = addDays(PAST_WEEK, 21)
    await commit([
      [past, 'Ana Reyes', '9-5'],
      [NEXT_WEEK, 'Ana Reyes', '9-5'],
    ])
    const states = await env.DB.prepare('SELECT week_start, state FROM schedule_week WHERE week_start IN (?, ?) ORDER BY week_start').bind(past, NEXT_WEEK).all()
    expect(states.results).toEqual([
      { week_start: past, state: 'published' },
      { week_start: NEXT_WEEK, state: 'draft' },
    ])
    const hours = await (await call(`/api/hours?date=${past}&person=${ana}`, { cookie: owner })).json<{ people: Array<{ minutes: number; shifts: unknown[] }> }>()
    expect(hours.people[0]?.shifts.length).toBeGreaterThan(0)
  })

  it('keeps a week that already exists in its state, and imports into it', async () => {
    const week = addDays(PAST_WEEK, 28)
    await env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start, state) VALUES (?, ?, ?, 'draft')").bind(`${MAIN}_${week}`, MAIN, week).run()
    const result = await preview([[week, 'Ana Reyes', '9-5']])
    expect(result.rows[0]).toMatchObject({ status: 'create', week: 'draft' })
    await commit([[week, 'Ana Reyes', '9-5']])
    const state = await env.DB.prepare('SELECT state FROM schedule_week WHERE week_start = ? AND location_id = ?').bind(week, MAIN).first('state')
    expect(state).toBe('draft')
  })

  it('says which shifts staff see at once, which wait in a draft week, and which become history', async () => {
    const published = addDays(NEXT_WEEK, 28)
    await call('/api/schedule/weeks/publish', { method: 'POST', cookie: owner, body: { locationId: MAIN, weekStart: published } })
    const rows: Cells[] = [
      [addDays(PAST_WEEK, 60), 'Ana Reyes', '9-5'],
      [addDays(NEXT_WEEK, 35), 'Ana Reyes', '9-5'],
      [addDays(published, 2), 'Ana Reyes', '9-5'],
    ]
    const result = await preview(rows)
    expect(result.rows.map((row) => (row.status === 'create' ? row.lands : row.status))).toEqual(['history', 'draft', 'visible'])
    expect((await commit(rows)).lands).toEqual({ visible: 1, draft: 1, history: 1 })
    const visible = await env.DB.prepare(
      "SELECT shift.date FROM shift JOIN schedule_week ON schedule_week.id = shift.week_id WHERE schedule_week.state = 'published' AND shift.person_id = ? AND shift.date >= ?",
    )
      .bind(ana, TODAY)
      .all<{ date: string }>()
    expect(visible.results.map((row) => row.date)).toContain(addDays(published, 2))
    expect(visible.results.map((row) => row.date)).not.toContain(addDays(NEXT_WEEK, 35))
  })

  it('reports from the import where shifts landed when a week was published after the check', async () => {
    const week = addDays(NEXT_WEEK, 42)
    const rows: Cells[] = [[addDays(week, 3), 'Ana Reyes', '9-5']]
    expect((await preview(rows)).rows[0]).toMatchObject({ status: 'create', lands: 'draft' })
    await call('/api/schedule/weeks/publish', { method: 'POST', cookie: owner, body: { locationId: MAIN, weekStart: week } })
    expect(await commit(rows)).toMatchObject({ created: 1, lands: { visible: 1, draft: 0, history: 0 } })
  })

  it('imports past shifts for someone who has left without bringing them back, and skips their upcoming ones', async () => {
    const week = addDays(PAST_WEEK, 35)
    const result = await commit([
      [week, 'Lee Former', '9-5'],
      [NEXT_WEEK, 'Lee Former', '9-5'],
    ])
    expect(result).toEqual({ created: 1, existing: 0, flagged: 0, notImported: 1, lands: { visible: 0, draft: 0, history: 1 } })
    const row = await env.DB.prepare('SELECT state FROM person WHERE id = ?').bind(former).first('state')
    expect(row).toBe('removed')
  })

  it('imports a double booking and a shift during time off, flagged, and records what was saved over', async () => {
    const week = addDays(PAST_WEEK, 42)
    await env.DB.prepare("INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES ('off-import', ?, ?, ?, 'approved')")
      .bind(ana, addDays(week, 2), addDays(week, 2))
      .run()
    const flaggedPreview = await preview([
      [week, 'Ana Reyes', '9-5'],
      [week, 'Ana Reyes', '1-6'],
      [addDays(week, 2), 'Ana Reyes', '9-5'],
    ])
    expect(flaggedPreview.rows.map((row) => (row.status === 'create' ? row.conflicts : null))).toEqual([['double_booking'], ['double_booking'], ['time_off']])
    expect(
      await commit([
        [week, 'Ana Reyes', '9-5'],
        [week, 'Ana Reyes', '1-6'],
        [addDays(week, 2), 'Ana Reyes', '9-5'],
      ]),
    ).toEqual({ created: 3, existing: 0, flagged: 3, notImported: 0, lands: { visible: 0, draft: 0, history: 3 } })
    const audit = await env.DB.prepare("SELECT actor_person_id, detail FROM audit_event WHERE action = 'schedule.imported' ORDER BY id DESC LIMIT 1").first<{
      actor_person_id: string
      detail: string
    }>()
    expect(JSON.parse(audit?.detail ?? '{}')).toEqual({
      rows: 3,
      first: week,
      last: addDays(week, 2),
      flagged: 3,
      weeksPublished: 1,
      overrode: ['double_booking', 'time_off'],
    })
    expect(audit?.actor_person_id).toBe('per-owner@example.com')
  })

  it('matches a location by name, and waits for the owner on one it does not know', async () => {
    const day = addDays(PAST_WEEK, 50)
    const result = await preview([
      [day, 'Ana Reyes', '9-5', 'riverside'],
      [day, 'Ana Reyes', '6-9', 'Harbour'],
    ])
    expect(result.rows[0]).toMatchObject({ status: 'create', locationId: SIDE })
    expect(result.rows[1]).toEqual({ line: 3, status: 'unmatched', person: null, location: 'Harbour' })
    const skipped = await preview([[day, 'Ana Reyes', '6-9', 'Harbour']], { people: {}, locations: { Harbour: null } })
    expect(skipped.rows[0]).toMatchObject({ status: 'skipped' })
  })
})

describe('calendars', () => {
  it('queues only upcoming shifts in a published week, never imported history', async () => {
    await env.DB.prepare("INSERT INTO calendar_account (id, email, refresh_token) VALUES (1, 'calendars@example.com', 'sealed')").run()
    const published = addDays(NEXT_WEEK, 7)
    await call('/api/schedule/weeks/publish', { method: 'POST', cookie: owner, body: { locationId: MAIN, weekStart: published } })
    await env.DB.prepare('DELETE FROM sync_outbox').run()

    const rows: Cells[] = [
      [addDays(PAST_WEEK, 56), 'Ana Reyes', '9-5'],
      [addDays(PAST_WEEK, 57), 'Ana Reyes', '9-5'],
      [addDays(NEXT_WEEK, 1), 'Ana Reyes', '9-5'],
      [addDays(published, 1), 'Ana Reyes', '9-5'],
    ]
    const result = await preview(rows)
    expect(result.rows.map((row) => row.status === 'create' && row.toCalendar)).toEqual([false, false, false, true])
    await commit(rows)
    const queued = await env.DB.prepare(
      "SELECT shift.date FROM sync_outbox JOIN shift ON shift.id = sync_outbox.subject_id WHERE sync_outbox.kind = 'shift'",
    ).all<{ date: string }>()
    expect(queued.results.map((row) => row.date)).toEqual([addDays(published, 1)])
  })
})
