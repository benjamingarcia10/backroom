import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ScheduleWeekResponse, ShiftSaved, WeekCopied } from '../../src/shared/api.ts'
import { call, cookieFor, errorCode, migrate, seedBusiness } from './support.ts'

let manager: string | undefined
const staffId = 'per-staff@example.com'
const post = (path: string, body: unknown) => call(path, { method: 'POST', cookie: manager, body })
const week = async (date: string): Promise<ScheduleWeekResponse> => (await call(`/api/schedule/week?location=loc-main&date=${date}`, { cookie: manager })).json()

// 2031-03-01 is a Saturday.
const SATURDAY = '2031-03-01'

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  await env.DB.batch([
    env.DB.prepare('UPDATE business SET week_start = 6'),
    env.DB.prepare("INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0)"),
  ])
  manager = await cookieFor('manager')
  await cookieFor('staff')
})

describe('a business whose week starts on Saturday', () => {
  it('reads any day as part of the week that began the Saturday before', async () => {
    for (const date of ['2031-03-01', '2031-03-05', '2031-03-07']) expect((await week(date)).weekStart, date).toBe(SATURDAY)
    expect((await week('2031-02-28')).weekStart).toBe('2031-02-22')
    expect((await week('2031-03-08')).weekStart).toBe('2031-03-08')
  })

  it('keeps Friday and the Saturday before it in one week, and the next Saturday out of it', async () => {
    const add = (date: string) => post('/api/schedule/shifts', { locationId: 'loc-main', personId: staffId, date, starts: 540, ends: 1020 })
    expect((await add('2031-03-01')).status).toBe(201)
    const friday = ((await (await add('2031-03-07')).json()) as ShiftSaved).shift
    expect((await add('2031-03-08')).status).toBe(201)
    expect((await week('2031-03-03')).shifts.map((shift) => shift.date)).toEqual(['2031-03-01', '2031-03-07'])

    const within = await call(`/api/schedule/shifts/${friday.id}`, { method: 'PUT', cookie: manager, body: { ...friday, date: '2031-03-02' } })
    expect(within.status, 'Sunday is inside the week').toBe(200)
    const moved = ((await within.json()) as ShiftSaved).shift
    const outside = await call(`/api/schedule/shifts/${friday.id}`, { method: 'PUT', cookie: manager, body: { ...moved, date: '2031-03-08' } })
    expect(outside.status, 'the next Saturday starts another week').toBe(400)
  })

  it('publishes and copies by Saturday, and refuses a Monday as the first day', async () => {
    const monday = await post('/api/schedule/weeks/publish', { locationId: 'loc-main', weekStart: '2031-03-03' })
    expect(monday.status).toBe(400)
    expect(await errorCode(monday)).toBe('invalid')
    expect((await post('/api/schedule/weeks/publish', { locationId: 'loc-main', weekStart: SATURDAY })).status).toBe(200)
    expect((await week(SATURDAY)).state).toBe('published')

    const copied = await post('/api/schedule/weeks/copy', { locationId: 'loc-main', weekStart: '2031-03-15' })
    expect(copied.status).toBe(200)
    expect((await copied.json()) as WeekCopied).toMatchObject({ copied: 1 })
    expect((await week('2031-03-15')).shifts.map((shift) => shift.date)).toEqual(['2031-03-15'])
  })
})
