import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ChecklistItemTicked, ChecklistTemplatesResponse, DayResponse } from '../../src/shared/api.ts'
import { addDays, todayIn, zonedInstant, zonedParts } from '../../src/shared/time.ts'
import { runCronJobs } from '../../src/worker/cron.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

const ZONE = 'America/Chicago'
const MAIN = 'loc-main'
const SIDE = 'loc-side'
/**
 * A Monday before today. The cron also deletes expired sessions, so a tick
 * dated after the test's sessions expire would sign everyone out.
 */
const MONDAY = '2026-10-05'

let owner: string | undefined
let manager: string | undefined
let staff: string | undefined
let staffId = ''
let otherStaff: string | undefined

const send = (method: string, path: string, body: unknown, cookie = owner) => call(path, { method, cookie, body })
const day = async (date: string, cookie = manager): Promise<DayResponse> => {
  const response = await call(`/api/tasks/day?date=${date}`, { cookie })
  expect(response.status).toBe(200)
  return response.json()
}
const runsAt = (response: DayResponse, locationId = MAIN) => response.locations.find((place) => place.id === locationId)?.runs ?? []

/** Runs the Worker's scheduled handler as if the cron fired at nine in the morning of `date`, business time. */
const cronAt = (date: string) => runCronJobs(env, zonedInstant(date, 9 * 60, ZONE))

async function template(body: Record<string, unknown>): Promise<string> {
  const response = await send('POST', '/api/tasks/checklists', { locationId: MAIN, weekdays: [0, 1, 2, 3, 4, 5, 6], ...body })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as { id: string }).id
}

const count = async (statement: string) => (await env.DB.prepare(statement).first<{ n: number }>())?.n

async function publishShiftFor(personId: string, date: string, locationId = MAIN) {
  const weekId = `${locationId}_${date}`
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES (?, ?, ?, 'published', '2031-01-01T00:00:00Z') ON CONFLICT DO NOTHING",
    ).bind(weekId, locationId, date),
    env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, 540, 1020)').bind(
      `shift-${personId}-${date}-${locationId}`,
      weekId,
      personId,
      date,
    ),
  ])
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  owner = await cookieFor('owner')
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  staffId = 'per-staff@example.com'
  await addPerson('other@example.com', 'staff')
  const { signIn } = await import('./support.ts')
  otherStaff = (await signIn('other@example.com')).cookie ?? undefined
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0), ('loc-side', 'Riverside', 1)").run()
})

describe('a checklist template', () => {
  it('is created, listed and read back with its steps in order', async () => {
    const id = await template({ name: 'Inventory', weekdays: [1], items: [{ label: 'Count the till' }, { label: 'Check the back room' }] })
    const listed: ChecklistTemplatesResponse = await (await call('/api/tasks/checklists', { cookie: owner })).json()
    expect(listed.templates.find((entry) => entry.id === id)).toMatchObject({
      name: 'Inventory',
      locationId: MAIN,
      weekdays: [1],
      items: [{ label: 'Count the till' }, { label: 'Check the back room' }],
    })
    expect(await auditActions()).toContain('checklist_template.added')
  })

  it('needs a name, a known location and at least one day', async () => {
    const empty = await send('POST', '/api/tasks/checklists', { name: ' ', locationId: MAIN, weekdays: [], items: [] })
    expect(empty.status).toBe(400)
    const body = (await empty.json()) as { error: { fields: Record<string, string> } }
    expect(Object.keys(body.error.fields)).toEqual(expect.arrayContaining(['name', 'weekdays']))
    const nowhere = await send('POST', '/api/tasks/checklists', { name: 'Opening', locationId: 'nowhere', weekdays: [1], items: [] })
    expect(nowhere.status).toBe(400)
    expect(await errorCode(nowhere)).toBe('invalid')
  })

  it('is changed only by an owner', async () => {
    const response = await send('POST', '/api/tasks/checklists', { name: 'Opening', locationId: MAIN, weekdays: [1], items: [] }, manager)
    expect(response.status).toBe(403)
  })
})

describe('the day’s checklist runs', () => {
  let opening = ''

  beforeAll(async () => {
    opening = await template({ name: 'Opening', items: [{ label: 'Unlock the door' }, { label: 'Lights on' }, { label: 'Count the float' }] })
    await template({ name: 'Weekend close', weekdays: [0, 6], items: [{ label: 'Lock up' }] })
    await template({ name: 'Nothing yet', items: [] })
  })

  it('are created by the cron job, once per template per day, however often it runs', async () => {
    await cronAt(MONDAY)
    await cronAt(MONDAY)
    await runCronJobs(env, zonedInstant(MONDAY, 17 * 60, ZONE))

    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${MONDAY}' AND template_id = '${opening}'`)).toBe(1)
    expect(await count(`SELECT count(*) AS n FROM checklist_run_item WHERE run_id = '${opening}_${MONDAY}'`)).toBe(3)
    const runs = runsAt(await day(MONDAY))
    expect(runs.map((run) => run.name)).toEqual(['Inventory', 'Opening'])
    expect(runs[1]?.items.map((item) => item.label)).toEqual(['Unlock the door', 'Lights on', 'Count the float'])
  })

  it('follow the template’s weekdays and skip a template with no steps', async () => {
    const saturday = addDays(MONDAY, 5)
    await cronAt(saturday)
    expect(runsAt(await day(saturday)).map((run) => run.name)).toEqual(['Opening', 'Weekend close'])
    expect(runsAt(await day(MONDAY)).map((run) => run.name)).not.toContain('Nothing yet')
  })

  it('use the business’s own date, not the date in UTC', async () => {
    const lateTuesday = zonedInstant(addDays(MONDAY, 1), 23 * 60 + 30, ZONE)
    expect(lateTuesday.toISOString().slice(0, 10), 'already Wednesday in UTC').toBe(addDays(MONDAY, 2))
    await runCronJobs(env, lateTuesday)
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${addDays(MONDAY, 1)}'`)).toBeGreaterThan(0)
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${addDays(MONDAY, 2)}'`)).toBe(0)
  })

  it('keep their steps when the template is edited later, and the next day takes the edit', async () => {
    const response = await send('PUT', `/api/tasks/checklists/${opening}`, {
      name: 'Opening up',
      locationId: MAIN,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      items: [{ label: 'Count the float' }, { label: 'Unlock the door' }, { label: 'Wipe the counter' }],
    })
    expect(response.status).toBe(200)

    const monday = runsAt(await day(MONDAY)).find((run) => run.id === `${opening}_${MONDAY}`)
    expect(monday?.name).toBe('Opening')
    expect(monday?.items.map((item) => item.label)).toEqual(['Unlock the door', 'Lights on', 'Count the float'])

    const thursday = addDays(MONDAY, 3)
    await cronAt(thursday)
    const next = runsAt(await day(thursday)).find((run) => run.id === `${opening}_${thursday}`)
    expect(next?.name).toBe('Opening up')
    expect(next?.items.map((item) => item.label)).toEqual(['Count the float', 'Unlock the door', 'Wipe the counter'])
  })

  it('survive the template being removed', async () => {
    const id = await template({ name: 'Short lived', items: [{ label: 'Only step' }] })
    const friday = addDays(MONDAY, 4)
    await cronAt(friday)
    expect((await send('DELETE', `/api/tasks/checklists/${id}`, undefined)).status).toBe(200)
    expect(runsAt(await day(friday)).find((run) => run.name === 'Short lived')?.items.map((item) => item.label)).toEqual(['Only step'])
  })

  it('are not made at an archived location', async () => {
    await template({ name: 'Riverside open', locationId: SIDE, items: [{ label: 'Open the shutters' }] })
    await env.DB.prepare("UPDATE location SET archived_at = '2031-01-01T00:00:00Z' WHERE id = ?").bind(SIDE).run()
    const sunday = addDays(MONDAY, 6)
    await cronAt(sunday)
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${sunday}' AND location_id = '${SIDE}'`)).toBe(0)
    await env.DB.prepare('UPDATE location SET archived_at = NULL WHERE id = ?').bind(SIDE).run()
  })

  it('for today are made when Today is first read, before the cron reaches the day', async () => {
    const today = todayIn(ZONE)
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${today}' AND template_id = '${opening}'`)).toBe(0)
    const response = await call('/api/tasks/today', { cookie: staff })
    expect(response.status).toBe(200)
    const read: DayResponse = await response.json()
    expect(read.date).toBe(today)
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${today}' AND template_id = '${opening}'`)).toBe(1)
    await call('/api/tasks/today', { cookie: staff })
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${today}' AND template_id = '${opening}'`)).toBe(1)
  })

  it('of a past day are only read, never made, by the day view', async () => {
    const past = '2026-02-03'
    expect(runsAt(await day(past))).toEqual([])
    expect(await count(`SELECT count(*) AS n FROM checklist_run WHERE date = '${past}'`)).toBe(0)
  })
})

describe('ticking an item', () => {
  let itemId = ''
  let secondItemId = ''
  const today = todayIn(ZONE)

  const tick = (id: string, done: boolean, cookie: string | undefined) => send('PUT', `/api/tasks/checklist-items/${id}`, { done }, cookie)

  beforeAll(async () => {
    await template({ name: 'Ticking', items: [{ label: 'First' }, { label: 'Second' }] })
    const read: DayResponse = await (await call('/api/tasks/today', { cookie: manager })).json()
    const run = runsAt(read).find((entry) => entry.name === 'Ticking')
    itemId = run?.items[0]?.id ?? ''
    secondItemId = run?.items[1]?.id ?? ''
    expect(itemId).not.toBe('')
  })

  it('is refused to staff who have no shift there today, who do not see the place at all', async () => {
    const read: DayResponse = await (await call('/api/tasks/today', { cookie: staff })).json()
    expect(read.onShift).toBe(false)
    expect(read.locations.find((place) => place.id === MAIN)).toBeUndefined()
    const response = await tick(itemId, true, staff)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('not_on_shift')
  })

  it('records who ticked it and when, once, however often the tick is sent', async () => {
    await publishShiftFor(staffId, today)
    const read: DayResponse = await (await call('/api/tasks/today', { cookie: staff })).json()
    expect(read.onShift).toBe(true)
    expect(read.locations.find((place) => place.id === MAIN)?.canWork).toBe(true)
    expect(read.locations.find((place) => place.id === SIDE)).toBeUndefined()

    const before = Date.now()
    const first = await tick(itemId, true, staff)
    expect(first.status).toBe(200)
    const { item } = (await first.json()) as ChecklistItemTicked
    expect(item.done).toMatchObject({ personId: staffId, name: 'staff' })
    expect(new Date(item.done?.at ?? 0).getTime()).toBeGreaterThanOrEqual(before - 1000)

    const again = (await (await tick(itemId, true, staff)).json()) as ChecklistItemTicked
    expect(again.item.done?.at).toBe(item.done?.at)
    expect((await auditActions()).filter((action) => action === 'checklist_item.ticked')).toHaveLength(1)
  })

  it('can be undone by someone else on shift, and both actions are in the audit trail', async () => {
    const otherId = 'per-other@example.com'
    await publishShiftFor(otherId, today)
    const undone = await tick(itemId, false, otherStaff)
    expect(undone.status).toBe(200)
    expect(((await undone.json()) as ChecklistItemTicked).item.done).toBeNull()
    const events = await env.DB.prepare(
      "SELECT action, actor_person_id AS actor, detail FROM audit_event WHERE entity = 'checklist_run_item' AND entity_id = ? ORDER BY id",
    )
      .bind(itemId)
      .all<{ action: string; actor: string; detail: string }>()
    expect(events.results.map((row) => [row.action, row.actor])).toEqual([
      ['checklist_item.ticked', staffId],
      ['checklist_item.unticked', otherId],
    ])
    expect(JSON.parse(events.results[1]?.detail ?? '{}')).toMatchObject({ tickedBy: staffId })
  })

  it('is open to a manager without a shift', async () => {
    const response = await tick(secondItemId, true, manager)
    expect(response.status).toBe(200)
  })

  it('on a past day is refused to staff and allowed to a manager', async () => {
    const past = runsAt(await day(MONDAY)).find((run) => run.name === 'Opening')?.items[0]?.id ?? ''
    await publishShiftFor(staffId, MONDAY)
    expect((await tick(past, true, staff)).status).toBe(403)
    expect((await tick(past, true, manager)).status).toBe(200)
  })

  it('that does not exist answers 404', async () => {
    const response = await tick('nothing-here', true, manager)
    expect(response.status).toBe(404)
  })

  it('is out of reach while the tasks module is off', async () => {
    await seedBusiness(['schedule'])
    try {
      expect((await tick(itemId, true, manager)).status).toBe(404)
      expect((await call('/api/tasks/today', { cookie: staff })).status).toBe(404)
    } finally {
      await seedBusiness()
    }
  })
})

describe('a closing checklist after midnight', () => {
  const LATE = 'loc-late'
  const today = todayIn(ZONE)
  const yesterday = addDays(today, -1)
  let itemId = ''

  async function staffWithShift(email: string, starts: number, ends: number) {
    await addPerson(email, 'staff')
    const { signIn } = await import('./support.ts')
    const weekId = `${LATE}_${yesterday}`
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES (?, ?, ?, 'published', '2031-01-01T00:00:00Z') ON CONFLICT DO NOTHING",
      ).bind(weekId, LATE, yesterday),
      env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, ?, ?)').bind(
        `shift-${email}`,
        weekId,
        `per-${email}`,
        yesterday,
        starts,
        ends,
      ),
    ])
    return (await signIn(email)).cookie ?? undefined
  }

  const tick = (cookie: string | undefined) => send('PUT', `/api/tasks/checklist-items/${itemId}`, { done: true }, cookie)
  const todayFor = async (cookie: string | undefined): Promise<DayResponse> => (await call('/api/tasks/today', { cookie })).json()

  beforeAll(async () => {
    await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-late', 'Late Street', 2)").run()
    await template({ name: 'Closing late', locationId: LATE, items: [{ label: 'Lock the back door' }] })
    await cronAt(yesterday)
    itemId = runsAt(await day(yesterday), LATE).find((run) => run.name === 'Closing late')?.items[0]?.id ?? ''
    expect(itemId).not.toBe('')
  })

  it('can be ticked by staff whose overnight shift that day has not ended, and Today shows that day', async () => {
    const nowMinutes = zonedParts(new Date(), ZONE).minutes
    const cookie = await staffWithShift('night@example.com', 23 * 60 + 59, nowMinutes)

    const read = await todayFor(cookie)
    expect(read.date).toBe(yesterday)
    expect(read.today).toBe(today)
    const place = read.locations.find((entry) => entry.id === LATE)
    expect(place?.canWork).toBe(true)
    expect(place?.runs.map((run) => run.name)).toContain('Closing late')

    expect((await tick(cookie)).status).toBe(200)
  })

  it('is refused to staff whose shift that day ended more than two hours ago', async () => {
    const cookie = await staffWithShift('early@example.com', 9 * 60, 17 * 60)
    const read = await todayFor(cookie)
    expect(read.date).toBe(today)
    const response = await tick(cookie)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('not_on_shift')
  })
})

describe('the day view', () => {
  it('is for managers; staff read only today', async () => {
    expect((await call(`/api/tasks/day?date=${MONDAY}`, { cookie: staff })).status).toBe(403)
    expect((await call('/api/tasks/day?date=soon', { cookie: manager })).status).toBe(400)
  })
})
