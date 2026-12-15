import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { shiftSchema, shiftUpdateSchema } from '../../src/shared/schemas.ts'
import { addDays } from '../../src/shared/time.ts'
import { MAX_ATTEMPTS, RUN_CALLS, drainOutbox, eventIdFor } from '../../src/worker/calendar/outbox.ts'
import { database } from '../../src/worker/db/client.ts'
import { createShift, publishWeek, updateShift } from '../../src/worker/schedule/shifts.ts'
import { addPerson, migrate, seedBusiness } from './support.ts'
import {
  ACCOUNT,
  calendarOf,
  connectDirectly,
  countingEnv,
  eventOf,
  eventsOf,
  googleCalls,
  outboxCount,
  settle,
  syncTables,
  useFakeGoogle,
  type FakeGoogle,
} from './calendar-support.ts'

const MAIN = 'loc-main'
/** A Monday far ahead, and the business week starts on Monday. */
const WEEK = '2031-06-02'
const BUSINESS = { weekStart: 1 }
const hour = (h: number) => h * 60
const LATER = () => new Date(Date.now() + 2 * 60 * 60_000)

let managerId = ''
let teoId = ''
let ninaId = ''
let fake: FakeGoogle
const db = () => database(env)
const actor = () => ({ personId: managerId })

async function addShift(personId: string, day = 0, fields: Record<string, unknown> = {}) {
  const outcome = await createShift(db(), actor(), BUSINESS, shiftSchema.parse({ locationId: MAIN, personId, date: addDays(WEEK, day), starts: hour(9), ends: hour(17), ...fields }))
  if (!outcome.ok) throw new Error(outcome.refusal.message)
  return outcome.value
}

async function publish(weekStart = WEEK) {
  const outcome = await publishWeek(db(), actor(), BUSINESS, { locationId: MAIN, weekStart })
  if (!outcome.ok) throw new Error(outcome.refusal.message)
}

async function row(kind: string, subjectId: string) {
  return env.DB.prepare('SELECT * FROM sync_outbox WHERE kind = ?1 AND subject_id = ?2')
    .bind(kind, subjectId)
    .first<{ generation: number; attempts: number; next_attempt_at: string; last_error: string | null; claim: string | null; failed_at: string | null }>()
}

async function failAtGoogle(failure: Record<string, unknown>) {
  await fake.fetch(new Request('http://fake/_fail', { method: 'POST', body: JSON.stringify(failure) }))
}

/** Teo's event id for a shift, in the calendar shared with him. */
function teoEventId(shiftId: string): string {
  const calendar = calendarOf(fake, 'teo@example.com')
  if (!calendar) throw new Error('Teo has no calendar')
  return eventIdFor(shiftId, calendar.id)
}

/** Shifts written straight to a draft week, then published, which queues them all. */
async function publishBulk(weekStart: string, count: number, personOf: (index: number) => string, prefix: string) {
  await env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start) VALUES (?1, 'loc-main', ?2) ON CONFLICT DO NOTHING")
    .bind(`loc-main_${weekStart}`, weekStart)
    .run()
  for (let index = 0; index < count; index += 1) {
    await env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(`${prefix}-${index}`, `loc-main_${weekStart}`, personOf(index), addDays(weekStart, index % 7), (index % 20) * 60, (index % 20) * 60 + 30)
      .run()
  }
  await publish(weekStart)
}

/** Runs the outbox once at each of `times` later moments, each past any retry time a run can set. */
async function runLater(times: number) {
  for (let index = 1; index <= times; index += 1) await drainOutbox(env, { now: new Date(Date.now() + index * 2 * 60 * 60_000) })
}

/** Teo and Nina have calendars, and Teo has one published shift waiting to be sent. */
async function oneShiftWaiting() {
  await connectDirectly(fake)
  await settle()
  const shift = await addShift(teoId)
  await publish()
  return shift
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  managerId = await addPerson('manager@example.com', 'manager')
  teoId = await addPerson('teo@example.com', 'staff')
  ninaId = await addPerson('nina@example.com', 'staff')
  await env.DB.prepare("INSERT INTO location (id, name, address, position) VALUES ('loc-main', 'Main Street', '1 Main Street', 0)").run()
})

beforeEach(async () => {
  fake = useFakeGoogle()
  await env.DB.batch(
    ['sync_outbox', 'calendar_event', 'calendar_link', 'calendar_account', 'shift', 'schedule_week'].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  )
  await env.DB.prepare("INSERT INTO sync_outbox (kind, subject_id) VALUES ('person', ?1), ('person', ?2)").bind(teoId, ninaId).run()
})

describe('sending the outbox', () => {
  it('sends a published shift once, and a second run sends nothing', async () => {
    const shift = await oneShiftWaiting()
    const first = await drainOutbox(env)
    expect(first.synced).toBe(1)
    expect(eventOf(fake, 'teo@example.com', shift.id)).toMatchObject({ summary: 'Shift at Main Street' })

    const before = googleCalls(fake)
    const second = await drainOutbox(env)
    expect(second).toMatchObject({ calls: 0, synced: 0 })
    expect(googleCalls(fake)).toBe(before)
    expect(await outboxCount()).toBe(0)
  })

  it('collapses five edits made before a run into one row and one call', async () => {
    const shift = await oneShiftWaiting()
    await settle()
    let version = shift.version
    for (const starts of [8, 10, 11, 12, 13]) {
      const outcome = await updateShift(db(), actor(), shift.id, shiftUpdateSchema.parse({ ...shift, version, starts: hour(starts), ends: hour(18) }))
      if (!outcome.ok) throw new Error(outcome.refusal.message)
      version = outcome.value.version
    }
    expect(await outboxCount()).toBe(1)
    expect((await row('shift', shift.id))?.generation).toBe(5)

    const before = googleCalls(fake)
    await drainOutbox(env)
    expect(googleCalls(fake) - before).toBe(1)
    expect(eventOf(fake, 'teo@example.com', shift.id)?.start?.dateTime).toBe('2031-06-02T18:00:00.000Z')
  })

  it('never makes more than its limit of calls, and eight runs send 120 shifts', async () => {
    await connectDirectly(fake)
    await settle()
    await publishBulk(addDays(WEEK, 7), 120, (index) => (index % 2 ? teoId : ninaId), 'shift-bulk')
    expect(await outboxCount()).toBe(120)

    const runs = []
    for (let run = 0; run < 120 / RUN_CALLS; run += 1) runs.push(await drainOutbox(env))
    expect(runs.map((run) => run.calls)).toEqual(runs.map(() => RUN_CALLS))
    expect(eventsOf(fake, 'teo@example.com').length + eventsOf(fake, 'nina@example.com').length).toBe(120)
    expect(await outboxCount()).toBe(0)
  })

  it('lets two runs at once share the rows without sending one twice', async () => {
    await connectDirectly(fake)
    await settle()
    for (let day = 0; day < 6; day += 1) await addShift(day % 2 ? teoId : ninaId, day)
    await publish()
    const [first, second] = await Promise.all([drainOutbox(env), drainOutbox(env)])
    expect(first.synced + second.synced).toBe(6)
    expect(first.calls + second.calls).toBe(6)
    expect(eventsOf(fake, 'teo@example.com')).toHaveLength(3)
    expect(eventsOf(fake, 'nina@example.com')).toHaveLength(3)
  })

  it('leaves a row another run holds until its lease ends', async () => {
    const shift = await oneShiftWaiting()
    await env.DB.prepare("UPDATE sync_outbox SET claim = 'other-run', next_attempt_at = ?1 WHERE subject_id = ?2")
      .bind(new Date(Date.now() + 60_000).toISOString(), shift.id)
      .run()
    expect((await drainOutbox(env)).synced).toBe(0)
    expect((await drainOutbox(env, { now: LATER() })).synced).toBe(1)
  })

  it('finishes the work of a run that crashed after recording where it was sending', async () => {
    const shift = await oneShiftWaiting()
    const calendar = calendarOf(fake, 'teo@example.com')
    if (!calendar) throw new Error('Teo has no calendar')
    // The crashed run had recorded the event and inserted it, then died before storing what it sent.
    await env.DB.prepare('INSERT INTO calendar_event (shift_id, calendar_id) VALUES (?1, ?2)').bind(shift.id, calendar.id).run()
    calendar.events[teoEventId(shift.id)] = { id: teoEventId(shift.id), status: 'confirmed', summary: 'Half sent' }

    await drainOutbox(env)
    expect(eventsOf(fake, 'teo@example.com')).toHaveLength(1)
    expect(eventOf(fake, 'teo@example.com', shift.id)?.summary).toBe('Shift at Main Street')
  })
})

interface FailureCase {
  name: string
  failure: Record<string, unknown> | null
  /** An event already in Teo's calendar under the shift's id. */
  existing?: 'confirmed' | 'cancelled'
  /** What the run should leave behind. */
  expectAfter: (shiftId: string) => Promise<void>
}

const failures: FailureCase[] = [
  {
    name: 'a 500 on insert keeps the row with a retry time and the reason',
    failure: { status: 500, method: 'POST', path: '/events', times: 1 },
    expectAfter: async (shiftId) => {
      const waiting = await row('shift', shiftId)
      expect(waiting).toMatchObject({ attempts: 1, last_error: 'google_unavailable', claim: null })
      expect(new Date(waiting?.next_attempt_at ?? 0).getTime()).toBeGreaterThan(Date.now())
    },
  },
  {
    name: 'a 503 with Retry-After waits at least that long',
    failure: { status: 503, method: 'POST', path: '/events', times: 1, retryAfter: 900 },
    expectAfter: async (shiftId) => {
      const waiting = await row('shift', shiftId)
      expect(new Date(waiting?.next_attempt_at ?? 0).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000)
    },
  },
  {
    name: 'a 429 stops the run and keeps the row for the time Google names, without counting an attempt',
    failure: { status: 429, times: 1, retryAfter: 120 },
    expectAfter: async (shiftId) => {
      const waiting = await row('shift', shiftId)
      expect(waiting?.attempts).toBe(0)
      expect(new Date(waiting?.next_attempt_at ?? 0).getTime()).toBeGreaterThan(Date.now() + 60_000)
    },
  },
  {
    name: 'a 403 rate limit is treated as a 429',
    failure: { status: 403, reason: 'rateLimitExceeded', times: 1 },
    expectAfter: async (shiftId) => expect((await row('shift', shiftId))?.attempts).toBe(0),
  },
  {
    name: 'a 403 that is not a rate limit counts an attempt with its reason, and the calendar is kept',
    failure: { status: 403, reason: 'forbidden', method: 'POST', path: '/events', times: 1 },
    expectAfter: async (shiftId) => {
      expect(await row('shift', shiftId)).toMatchObject({ attempts: 1, last_error: 'google_forbidden', claim: null })
      expect(Object.keys(fake.state.calendars)).toHaveLength(2)
      expect(await outboxCount()).toBe(1)
    },
  },
  {
    name: 'a 409 on insert means the event exists, so it is updated in place',
    failure: { status: 409, method: 'POST', path: '/events', times: 1 },
    existing: 'confirmed',
    expectAfter: async (shiftId) => expect(await row('shift', shiftId)).toBeNull(),
  },
  {
    name: 'an id deleted earlier answers 409 on insert, and the update brings the event back',
    failure: null,
    existing: 'cancelled',
    expectAfter: async (shiftId) => {
      expect(await row('shift', shiftId)).toBeNull()
      expect(eventOf(fake, 'teo@example.com', shiftId)?.status).toBe('confirmed')
    },
  },
  {
    name: 'a 409 on insert and then a 404 on update counts an attempt as a conflict over the id',
    failure: { status: 404, method: 'PUT', path: '/events', times: 1 },
    existing: 'cancelled',
    expectAfter: async (shiftId) => expect(await row('shift', shiftId)).toMatchObject({ attempts: 1, last_error: 'event_conflict', claim: null }),
  },
]

describe.each(failures)('when Google answers with a failure: $name', ({ failure, existing, expectAfter }) => {
  it('keeps every change and sends it exactly once after recovery', async () => {
    const shift = await oneShiftWaiting()
    const calendar = calendarOf(fake, 'teo@example.com')
    if (existing && calendar) calendar.events[teoEventId(shift.id)] = { id: teoEventId(shift.id), status: existing, summary: 'Old' }
    if (failure) await failAtGoogle(failure)
    await drainOutbox(env)
    await expectAfter(shift.id)

    await fake.fetch(new Request('http://fake/_recover', { method: 'POST' }))
    await settle(LATER())
    expect(eventsOf(fake, 'teo@example.com').filter((event) => event.id === teoEventId(shift.id))).toHaveLength(1)
    expect(eventOf(fake, 'teo@example.com', shift.id)?.summary).toBe('Shift at Main Street')
  })
})

describe('a long outage at Google', () => {
  it('never stops a change, stays cheap while it lasts, and sends everything once after', async () => {
    await connectDirectly(fake)
    await settle()
    await publishBulk(addDays(WEEK, 7), 20, (index) => (index % 2 ? teoId : ninaId), 'shift-outage')
    await failAtGoogle({ status: 503, path: '/calendar/' })

    const start = Date.now()
    const ticks = 8 * 12
    let busyTicks = 0
    let calls = 0
    for (let tick = 1; tick <= ticks; tick += 1) {
      const run = await drainOutbox(env, { now: new Date(start + tick * 5 * 60_000) })
      if (run.rows > 0) busyTicks += 1
      calls += run.calls
    }
    const attempts = await env.DB.prepare('SELECT sum(attempts) AS total, count(failed_at) AS parked FROM sync_outbox').first<{ total: number; parked: number }>()
    expect(attempts?.parked, 'a change waiting on Google never stops').toBe(0)
    // Eight hours of ticks every five minutes. Backoff grows to an hour, so only a handful of ticks reach Google.
    expect(busyTicks).toBeLessThanOrEqual(16)
    expect(calls).toBeLessThanOrEqual(busyTicks * 3)
    expect(attempts?.total, 'rows a paused run leaves alone count no attempt').toBeLessThanOrEqual(busyTicks * 3)
    expect(await env.DB.prepare("SELECT count(*) AS n FROM sync_outbox WHERE last_error = 'google_unavailable'").first('n')).toBeGreaterThan(0)

    await fake.fetch(new Request('http://fake/_recover', { method: 'POST' }))
    const before = fake.state.requests.length
    await settle(new Date(start + 10 * 60 * 60_000))
    expect(await outboxCount()).toBe(0)
    expect(eventsOf(fake, 'teo@example.com').length + eventsOf(fake, 'nina@example.com').length).toBe(20)
    const inserts = fake.state.requests.slice(before).filter((request) => request.method === 'POST' && request.path.endsWith('/events'))
    expect(inserts.length, 'no event is inserted twice').toBeLessThanOrEqual(20)
    const all = Object.values(fake.state.calendars).flatMap((calendar) => Object.values(calendar.events))
    expect(all.filter((event) => event.status === 'confirmed')).toHaveLength(20)
    expect(new Set(all.map((event) => event.id)).size).toBe(all.length)
  })
})

describe('rows that cannot make progress', () => {
  it('never hold up another person, and a run with nothing due writes nothing', async () => {
    // Google refuses to make Teo a calendar, so his shifts wait on it.
    await failAtGoogle({ status: 403, reason: 'forbidden', method: 'POST', path: '/calendars', body: 'teo' })
    await connectDirectly(fake)
    await settle()
    expect(calendarOf(fake, 'nina@example.com')).toBeDefined()
    expect(calendarOf(fake, 'teo@example.com')).toBeUndefined()
    expect(await row('person', teoId)).toMatchObject({ attempts: 1, last_error: 'google_forbidden' })

    await publishBulk(addDays(WEEK, 7), RUN_CALLS + 5, () => teoId, 'shift-blocked')
    await drainOutbox(env)
    await drainOutbox(env)
    const waiting = await env.DB.prepare("SELECT count(*) AS n FROM sync_outbox WHERE kind = 'shift' AND next_attempt_at > ?1")
      .bind(new Date().toISOString())
      .first('n')
    expect(waiting, 'every blocked row waits for a later time').toBe(RUN_CALLS + 5)

    const nina = await addShift(ninaId)
    await publish()
    await drainOutbox(env)
    expect(eventOf(fake, 'nina@example.com', nina.id)).toBeDefined()

    const before = await syncTables()
    const counted = countingEnv()
    const idle = await drainOutbox(counted.env)
    expect(idle).toMatchObject({ rows: 0, calls: 0 })
    expect(counted.roundTrips(), 'an idle run reads once').toBe(1)
    expect(await syncTables()).toEqual(before)
  })

  it('shows why a person has no calendar, and stops after its last attempt until the owner acts', async () => {
    await failAtGoogle({ status: 403, reason: 'forbidden', method: 'POST', path: '/calendars', body: 'teo' })
    await connectDirectly(fake)
    await settle()
    await runLater(MAX_ATTEMPTS)
    const parked = await row('person', teoId)
    expect(parked).toMatchObject({ attempts: MAX_ATTEMPTS, last_error: 'google_forbidden', claim: null })
    expect(parked?.failed_at).not.toBeNull()

    const calls = googleCalls(fake)
    await runLater(3)
    expect(googleCalls(fake), 'a parked row is not sent again by itself').toBe(calls)
  })

  it('keeps a shift waiting on a person whose own row stopped, and stops it too', async () => {
    await failAtGoogle({ status: 403, reason: 'forbidden', method: 'POST', path: '/calendars', body: 'teo' })
    await connectDirectly(fake)
    await settle()
    await runLater(MAX_ATTEMPTS)
    expect((await row('person', teoId))?.failed_at).not.toBeNull()
    const shift = await addShift(teoId)
    await publish()
    await drainOutbox(env)
    const waiting = await row('shift', shift.id)
    expect(waiting).toMatchObject({ last_error: 'calendar_missing' })
    expect(waiting?.failed_at, 'no calendar is coming until the owner acts').not.toBeNull()
  })

  it('stops retrying an event Google keeps refusing, and says why', async () => {
    const shift = await oneShiftWaiting()
    await failAtGoogle({ status: 400, method: 'POST', path: '/events' })
    await runLater(MAX_ATTEMPTS + 2)
    const parked = await row('shift', shift.id)
    expect(parked).toMatchObject({ attempts: MAX_ATTEMPTS, last_error: 'google_rejected_400' })
    expect(parked?.failed_at).not.toBeNull()
  })

  it('never reads a stopped row on an idle tick', async () => {
    await connectDirectly(fake)
    await settle()
    await env.DB.prepare(
      "INSERT INTO sync_outbox (kind, subject_id, attempts, last_error, failed_at) SELECT 'shift', 'parked-' || value, 10, 'google_forbidden', '2031-01-01T00:00:00.000Z' FROM json_each(?1)",
    )
      .bind(JSON.stringify(Array.from({ length: 500 }, (_, index) => index)))
      .run()
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT 1 FROM sync_outbox WHERE failed_at IS NULL AND next_attempt_at <= ?1
        AND EXISTS (SELECT 1 FROM calendar_account WHERE state = 'connected' AND (paused_until IS NULL OR paused_until <= ?1))
        AND EXISTS (SELECT 1 FROM business, json_each(business.modules) WHERE json_each.value = 'calendar_sync') LIMIT 1`,
    )
      .bind(new Date().toISOString())
      .all<{ detail: string }>()
    expect(plan.results.map((step) => step.detail).join('\n')).toMatch(/SEARCH sync_outbox USING (COVERING )?INDEX sync_outbox_due_idx/)
    const counted = countingEnv()
    expect(await drainOutbox(counted.env)).toMatchObject({ rows: 0, calls: 0 })
    expect(counted.roundTrips()).toBe(1)
  })

  it('reads once and writes nothing when the calendar is not connected or the module is off', async () => {
    for (const setUp of [
      async () => undefined,
      async () => {
        await connectDirectly(fake)
        await env.DB.prepare("UPDATE business SET modules = (SELECT json_group_array(value) FROM json_each(business.modules) WHERE value <> 'calendar_sync')").run()
      },
    ]) {
      await setUp()
      const before = await syncTables()
      const counted = countingEnv()
      expect(await drainOutbox(counted.env)).toMatchObject({ rows: 0, calls: 0 })
      expect(counted.roundTrips()).toBe(1)
      expect(await syncTables()).toEqual(before)
    }
    await seedBusiness()
  })
})

describe('tokens and calendars that go away', () => {
  it('refreshes an expired access token once and carries on', async () => {
    const shift = await oneShiftWaiting()
    await fake.fetch(new Request('http://fake/_expire', { method: 'POST' }))
    const run = await drainOutbox(env)
    expect(run.synced).toBe(1)
    expect(eventOf(fake, 'teo@example.com', shift.id)).toBeDefined()
    expect(fake.state.requests.filter((request) => request.path === '/token')).toHaveLength(2)
  })

  it('asks the owner to reconnect when Google refuses the refresh token, and keeps every row', async () => {
    const shift = await oneShiftWaiting()
    await fake.fetch(new Request('http://fake/_revoke', { method: 'POST' }))
    await fake.fetch(new Request('http://fake/_expire', { method: 'POST' }))
    const run = await drainOutbox(env)
    expect(run.stopped).toBe('revoked')
    expect(await env.DB.prepare('SELECT state FROM calendar_account').first('state')).toBe('reconnect')
    expect(await row('shift', shift.id)).toMatchObject({ claim: null })

    const before = googleCalls(fake)
    await drainOutbox(env, { now: LATER() })
    expect(googleCalls(fake)).toBe(before)
  })

  it('makes the calendar again when its owner deleted it at Google', async () => {
    const shift = await oneShiftWaiting()
    await settle()
    const old = calendarOf(fake, 'teo@example.com')
    await fake.fetch(new Request('http://fake/_delete-calendar', { method: 'POST', body: JSON.stringify({ id: old?.id }) }))

    const outcome = await updateShift(db(), actor(), shift.id, shiftUpdateSchema.parse({ ...shift, starts: hour(7) }))
    expect(outcome.ok).toBe(true)
    await settle()
    const remade = calendarOf(fake, 'teo@example.com')
    expect(remade?.id).not.toBe(old?.id)
    expect(remade?.acl['user:teo@example.com']?.role).toBe('reader')
    expect(eventOf(fake, 'teo@example.com', shift.id)?.start?.dateTime).toBe('2031-06-02T12:00:00.000Z')
  })

  it('counts a delete of an event that is already gone as done', async () => {
    const shift = await oneShiftWaiting()
    await settle()
    const calendar = calendarOf(fake, 'teo@example.com')
    const event = calendar?.events[teoEventId(shift.id)]
    if (event) event.status = 'cancelled'
    const outcome = await updateShift(db(), actor(), shift.id, shiftUpdateSchema.parse({ ...shift, personId: ninaId }))
    expect(outcome.ok).toBe(true)
    await settle()
    expect(eventOf(fake, 'nina@example.com', shift.id)).toBeDefined()
    expect(await outboxCount()).toBe(0)
  })

  it('gives a shift that moves to someone else an id of its own in their calendar', async () => {
    const shift = await oneShiftWaiting()
    await settle()
    const inTeos = teoEventId(shift.id)
    const outcome = await updateShift(db(), actor(), shift.id, shiftUpdateSchema.parse({ ...shift, personId: ninaId }))
    expect(outcome.ok).toBe(true)
    await settle()
    const moved = eventOf(fake, 'nina@example.com', shift.id)
    expect(moved?.id).toBeDefined()
    expect(moved?.id).not.toBe(inTeos)
    expect(calendarOf(fake, 'teo@example.com')?.events[inTeos]?.status).toBe('cancelled')
  })

  it('marks a person whose address Google will not share with, and still keeps their calendar', async () => {
    await fake.fetch(new Request('http://fake/_configure', { method: 'POST', body: JSON.stringify({ refusedAddresses: ['nina@example.com'] }) }))
    await connectDirectly(fake)
    await settle()
    expect(await env.DB.prepare('SELECT problem FROM calendar_link WHERE person_id = ?1').bind(ninaId).first('problem')).toBe('address_refused')
    expect(Object.values(fake.state.calendars).map((calendar) => calendar.summary)).toContain('Test Shop shifts · nina')
    expect(await outboxCount()).toBe(0)
  })
})

describe('the account', () => {
  it('shares each calendar read-only with its person and nobody else', async () => {
    await connectDirectly(fake)
    await settle()
    for (const email of ['teo@example.com', 'nina@example.com']) {
      const calendar = calendarOf(fake, email)
      expect(calendar?.owner).toBe(ACCOUNT)
      expect(calendar?.acl).toEqual({ [`user:${email}`]: { role: 'reader', scope: { type: 'user', value: email } } })
    }
  })
})
