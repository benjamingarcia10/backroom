import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DayResponse, RecurringTasksResponse } from '../../src/shared/api.ts'
import { fallsOn, weekdayMask, weekdaysOf } from '../../src/shared/tasks.ts'
import { addDays, weekdayOf, zonedInstant } from '../../src/shared/time.ts'
import { runCronJobs } from '../../src/worker/cron.ts'
import { call, cookieFor, migrate, seedBusiness } from './support.ts'

const ZONE = 'America/Chicago'
const MAIN = 'loc-main'
/**
 * A Monday before today. The cron also deletes expired sessions, so a tick
 * dated after the test's sessions expire would sign everyone out.
 */
const MONDAY = '2026-06-01'

let manager: string | undefined
let staff: string | undefined

const cronAt = (date: string) => runCronJobs(env, zonedInstant(date, 9 * 60, ZONE))
const tasksOn = async (date: string): Promise<string[]> => {
  const response: DayResponse = await (await call(`/api/tasks/day?date=${date}`, { cookie: manager })).json()
  return response.locations.flatMap((place) => place.tasks.map((task) => task.title))
}
const setWeekStart = (weekStart: number) => env.DB.prepare('UPDATE business SET week_start = ?').bind(weekStart).run()

async function repeat(title: string, weekdays: number[]): Promise<string> {
  const response = await call('/api/tasks/recurring', { method: 'POST', cookie: manager, body: { title, locationId: MAIN, weekdays } })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  return ((await response.json()) as { id: string }).id
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  await env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0)").run()
})

describe('weekday masks', () => {
  it('store each weekday as one bit, Sunday first', () => {
    expect(weekdayMask([0])).toBe(1)
    expect(weekdayMask([1, 3, 5])).toBe(0b101010)
    expect(weekdaysOf(weekdayMask([6, 1]))).toEqual([1, 6])
    expect(fallsOn(weekdayMask([1]), weekdayOf(MONDAY))).toBe(true)
    expect(fallsOn(weekdayMask([1]), weekdayOf(addDays(MONDAY, 1)))).toBe(false)
  })
})

describe('a recurring task', () => {
  it('is for managers to create', async () => {
    const response = await call('/api/tasks/recurring', { method: 'POST', cookie: staff, body: { title: 'Sweep', locationId: MAIN, weekdays: [1] } })
    expect(response.status).toBe(403)
  })

  it('appears on its weekday only, once, however often the cron runs', async () => {
    await repeat('Take out the recycling', [1])
    for (let offset = 0; offset < 7; offset++) {
      await cronAt(addDays(MONDAY, offset))
      await cronAt(addDays(MONDAY, offset))
    }
    expect(await tasksOn(MONDAY)).toEqual(['Take out the recycling'])
    for (let offset = 1; offset < 7; offset++) expect(await tasksOn(addDays(MONDAY, offset)), addDays(MONDAY, offset)).toEqual([])
    const rows = await env.DB.prepare("SELECT count(*) AS n FROM task WHERE title = 'Take out the recycling'").first<{ n: number }>()
    expect(rows?.n).toBe(1)
  })

  it('keeps its weekdays when the business moves the start of its week', async () => {
    await repeat('Water the plants', [1, 4])
    const nextMonday = addDays(MONDAY, 7)
    await setWeekStart(0)
    try {
      for (let offset = 0; offset < 7; offset++) await cronAt(addDays(nextMonday, offset))
      const days: string[] = []
      for (let offset = 0; offset < 7; offset++) {
        if ((await tasksOn(addDays(nextMonday, offset))).includes('Water the plants')) days.push(addDays(nextMonday, offset))
      }
      expect(days).toEqual([nextMonday, addDays(nextMonday, 3)])
      expect(days.map(weekdayOf)).toEqual([1, 4])
    } finally {
      await setWeekStart(1)
    }
  })

  it('lists, and once removed, makes no more tasks and keeps the ones it made', async () => {
    const id = await repeat('Wipe the windows', [2])
    const tuesday = addDays(MONDAY, 15)
    await cronAt(tuesday)
    const listed: RecurringTasksResponse = await (await call('/api/tasks/recurring', { cookie: manager })).json()
    expect(listed.recurring.find((entry) => entry.id === id)).toMatchObject({ title: 'Wipe the windows', weekdays: [2], locationId: MAIN })

    expect((await call(`/api/tasks/recurring/${id}`, { method: 'DELETE', cookie: manager })).status).toBe(200)
    await cronAt(addDays(tuesday, 7))
    expect(await tasksOn(addDays(tuesday, 7))).not.toContain('Wipe the windows')
    expect(await tasksOn(tuesday)).toContain('Wipe the windows')
    const after: RecurringTasksResponse = await (await call('/api/tasks/recurring', { cookie: manager })).json()
    expect(after.recurring.map((entry) => entry.id)).not.toContain(id)
  })

  it('does not bring back a day’s task that a manager removed', async () => {
    await repeat('Restock the bags', [3])
    const wednesday = addDays(MONDAY, 23)
    await cronAt(wednesday)
    const read: DayResponse = await (await call(`/api/tasks/day?date=${wednesday}`, { cookie: manager })).json()
    const made = read.locations[0]?.tasks.find((task) => task.title === 'Restock the bags')
    expect(made?.recurring).toBe(true)
    expect((await call(`/api/tasks/${made?.id}`, { method: 'DELETE', cookie: manager })).status).toBe(200)
    await cronAt(wednesday)
    expect(await tasksOn(wednesday)).not.toContain('Restock the bags')
  })
})
