import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DayResponse, TaskSaved } from '../../src/shared/api.ts'
import { todayIn } from '../../src/shared/time.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness, signIn } from './support.ts'

const MAIN = 'loc-main'
const SIDE = 'loc-side'
const today = todayIn('America/Chicago')

let manager: string | undefined
let staff: string | undefined
let other: string | undefined
const staffId = 'per-staff@example.com'
const otherId = 'per-other@example.com'

const post = (body: Record<string, unknown>, cookie = manager) => call('/api/tasks', { method: 'POST', cookie, body })
const done = (id: string, value: boolean, cookie: string | undefined) => call(`/api/tasks/${id}`, { method: 'PUT', cookie, body: { done: value } })
const todayFor = async (cookie: string | undefined): Promise<DayResponse> => (await call('/api/tasks/today', { cookie })).json()

async function shift(id: string, personId: string, date: string, locationId = MAIN) {
  const weekId = `${locationId}_${date}`
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO schedule_week (id, location_id, week_start, state) VALUES (?, ?, ?, 'published') ON CONFLICT DO NOTHING",
    ).bind(weekId, locationId, date),
    env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, 540, 1020)').bind(id, weekId, personId, date),
  ])
}

async function create(body: Record<string, unknown>) {
  const response = await post({ locationId: MAIN, date: today, ...body })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as TaskSaved).task
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  await addPerson('other@example.com', 'staff')
  other = (await signIn('other@example.com')).cookie ?? undefined
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0), ('loc-side', 'Riverside', 1)").run()
  await shift('shift-staff', staffId, today)
  await shift('shift-other-side', otherId, today, SIDE)
})

describe('a task', () => {
  it('is assigned by a manager to a shift, and staff see it as theirs', async () => {
    const first = await create({ title: 'Price the new stock', shiftId: 'shift-staff' })
    await create({ title: 'Face the shelves', shiftId: 'shift-staff' })
    expect(first.shift).toMatchObject({ id: 'shift-staff', personId: staffId, personName: 'staff', starts: 540, ends: 1020 })
    expect(first.done).toBeNull()
    expect(await auditActions()).toContain('task.added')

    const read = await todayFor(staff)
    const tasks = read.locations.find((place) => place.id === MAIN)?.tasks ?? []
    expect(tasks.filter((task) => task.shift?.personId === staffId).map((task) => task.title)).toEqual(['Price the new stock', 'Face the shelves'])
  })

  it('is refused to staff to create', async () => {
    expect((await post({ title: 'Nap', locationId: MAIN, date: today }, staff)).status).toBe(403)
  })

  it('must name a shift on that day at that location', async () => {
    const elsewhere = await post({ title: 'Wrong place', locationId: MAIN, date: today, shiftId: 'shift-other-side' })
    expect(elsewhere.status).toBe(400)
    expect(await errorCode(elsewhere)).toBe('invalid')
    const missing = await post({ title: 'No such shift', locationId: MAIN, date: today, shiftId: 'nope' })
    expect(missing.status).toBe(400)
    const noPlace = await post({ title: 'No such place', locationId: 'nowhere', date: today })
    expect(noPlace.status).toBe(400)
  })

  it('is completed by staff on shift there, and the manager sees who and when', async () => {
    const task = await create({ title: 'Call the supplier' })
    const response = await done(task.id, true, staff)
    expect(response.status).toBe(200)
    const saved = ((await response.json()) as TaskSaved).task
    expect(saved.done).toMatchObject({ personId: staffId, name: 'staff' })

    const managerView: DayResponse = await (await call(`/api/tasks/day?date=${today}`, { cookie: manager })).json()
    const seen = managerView.locations.find((place) => place.id === MAIN)?.tasks.find((entry) => entry.id === task.id)
    expect(seen?.done).toEqual(saved.done)
    expect(await auditActions()).toContain('task.completed')
  })

  it('cannot be completed by staff working elsewhere today', async () => {
    const task = await create({ title: 'Not for the other location' })
    const response = await done(task.id, true, other)
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('not_on_shift')
  })

  it('can be reopened, which is recorded', async () => {
    const task = await create({ title: 'Reopen me' })
    await done(task.id, true, staff)
    const reopened = await done(task.id, false, staff)
    expect(((await reopened.json()) as TaskSaved).task.done).toBeNull()
    expect(await auditActions()).toContain('task.reopened')
  })

  it('is removed by a manager and leaves the day', async () => {
    const task = await create({ title: 'Remove me' })
    expect((await call(`/api/tasks/${task.id}`, { method: 'DELETE', cookie: manager })).status).toBe(200)
    const read = await todayFor(manager)
    expect(read.locations.flatMap((place) => place.tasks).map((entry) => entry.id)).not.toContain(task.id)
    expect((await done(task.id, true, manager)).status).toBe(404)
  })

  it('stays on the day as a whole-day task when its shift is removed', async () => {
    await shift('shift-gone', staffId, '2031-06-02')
    const response = await post({ title: 'Outlives its shift', locationId: MAIN, date: '2031-06-02', shiftId: 'shift-gone' })
    const task = ((await response.json()) as TaskSaved).task
    await env.DB.prepare("DELETE FROM shift WHERE id = 'shift-gone'").run()
    const read: DayResponse = await (await call('/api/tasks/day?date=2031-06-02', { cookie: manager })).json()
    expect(read.locations.find((place) => place.id === MAIN)?.tasks.find((entry) => entry.id === task.id)?.shift).toBeNull()
  })

  it('moves with its shift to another day while open, and a done one keeps its day', async () => {
    await shift('shift-moving', staffId, '2031-06-09')
    await post({ title: 'Count the till', locationId: MAIN, date: '2031-06-09', shiftId: 'shift-moving' })
    const finished = ((await (await post({ title: 'Sweep up', locationId: MAIN, date: '2031-06-09', shiftId: 'shift-moving' })).json()) as TaskSaved).task
    expect((await done(finished.id, true, manager)).status).toBe(200)

    const moved = await call('/api/schedule/shifts/shift-moving', {
      method: 'PUT',
      cookie: manager,
      body: { version: 1, personId: staffId, date: '2031-06-10', starts: 540, ends: 1020 },
    })
    expect(moved.status, JSON.stringify(await moved.clone().json())).toBe(200)

    const titlesOn = async (date: string) => {
      const read: DayResponse = await (await call(`/api/tasks/day?date=${date}`, { cookie: manager })).json()
      return read.locations.flatMap((place) => place.tasks).map((entry) => entry.title)
    }
    expect(await titlesOn('2031-06-10')).toEqual(['Count the till'])
    expect(await titlesOn('2031-06-09')).toEqual(['Sweep up'])
  })

  it('stays put when a stale save of its shift is refused', async () => {
    await shift('shift-stale', staffId, '2031-06-16')
    await post({ title: 'Stay here', locationId: MAIN, date: '2031-06-16', shiftId: 'shift-stale' })
    const stale = await call('/api/schedule/shifts/shift-stale', {
      method: 'PUT',
      cookie: manager,
      body: { version: 7, personId: staffId, date: '2031-06-17', starts: 540, ends: 1020 },
    })
    expect(stale.status).toBe(409)
    const read: DayResponse = await (await call('/api/tasks/day?date=2031-06-16', { cookie: manager })).json()
    expect(read.locations.flatMap((place) => place.tasks).map((entry) => entry.title)).toEqual(['Stay here'])
  })

  it('stays put when a move of its shift is held for a conflict, and moves when the manager saves anyway', async () => {
    await shift('shift-held', staffId, '2031-06-23')
    await shift('shift-in-the-way', staffId, '2031-06-24')
    await post({ title: 'Follow me', locationId: MAIN, date: '2031-06-23', shiftId: 'shift-held' })
    const move = (override: boolean) =>
      call('/api/schedule/shifts/shift-held', {
        method: 'PUT',
        cookie: manager,
        body: { version: 1, personId: staffId, date: '2031-06-24', starts: 540, ends: 1020, override },
      })
    const titlesOn = async (date: string) => {
      const read: DayResponse = await (await call(`/api/tasks/day?date=${date}`, { cookie: manager })).json()
      return read.locations.flatMap((place) => place.tasks).map((entry) => entry.title)
    }

    const held = await move(false)
    expect(held.status).toBe(409)
    expect(await errorCode(held)).toBe('conflicts')
    expect(await titlesOn('2031-06-23')).toEqual(['Follow me'])

    const saved = await move(true)
    expect(saved.status, JSON.stringify(await saved.clone().json())).toBe(200)
    expect(await titlesOn('2031-06-23')).toEqual([])
    expect(await titlesOn('2031-06-24')).toEqual(['Follow me'])
  })
})

describe('the day', () => {
  it('lists each location’s published shifts with names', async () => {
    const read = await todayFor(manager)
    expect(read.locations.find((place) => place.id === MAIN)?.shifts).toEqual([
      { id: 'shift-staff', personId: staffId, personName: 'staff', starts: 540, ends: 1020 },
    ])
  })
})

describe('today for staff when the business has several locations', () => {
  beforeAll(async () => {
    await env.DB.prepare(
      `INSERT INTO checklist_run (id, location_id, date, name) VALUES ('run-main', 'loc-main', ?1, 'Open Main Street'), ('run-side', 'loc-side', ?1, 'Open Riverside')`,
    )
      .bind(today)
      .run()
  })

  const runsOf = (day: DayResponse) => day.locations.flatMap((place) => place.runs.map((run) => run.name))

  it('shows staff only the checklists and tasks where they work today', async () => {
    await create({ title: 'Sweep the side yard', locationId: SIDE })
    const mine = await todayFor(staff)
    expect(mine.locations.map((place) => place.id)).toEqual([MAIN])
    expect(runsOf(mine)).toEqual(['Open Main Street'])
    expect(mine.locations.flatMap((place) => place.tasks).map((task) => task.title)).not.toContain('Sweep the side yard')

    const theirs = await todayFor(other)
    expect(theirs.locations.map((place) => place.id)).toEqual([SIDE])
    expect(runsOf(theirs)).toEqual(['Open Riverside'])
  })

  it('shows staff with no shift today no location at all', async () => {
    await addPerson('idle@example.com', 'staff')
    const idle = (await signIn('idle@example.com')).cookie ?? undefined
    const day = await todayFor(idle)
    expect(day.locations).toEqual([])
  })

  it('still shows a manager every location', async () => {
    const day = await todayFor(manager)
    expect(day.locations.map((place) => place.id)).toEqual([MAIN, SIDE])
    expect(runsOf(day)).toEqual(['Open Main Street', 'Open Riverside'])
  })
})
