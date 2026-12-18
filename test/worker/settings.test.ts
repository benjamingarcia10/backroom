import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SettingsResponse, WorkplaceResponse } from '../../src/shared/api.ts'
import { router } from '../../src/worker/app.ts'
import { allow, guard } from '../../src/worker/auth/guard.ts'
import { enrol } from './device-support.ts'
import { raceBeforeBatch } from './race-support.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness, useApp } from './support.ts'

let owner: string | undefined
let staff: string | undefined

const put = (path: string, body: unknown) => call(path, { method: 'PUT', cookie: owner, body })
const post = (path: string, body: unknown) => call(path, { method: 'POST', cookie: owner, body })
const remove = (path: string) => call(path, { method: 'DELETE', cookie: owner })
const settings = async (): Promise<SettingsResponse> => (await call('/api/settings', { cookie: owner })).json()

const weekdays = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, opens: 540, closes: 1020 }))

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  owner = await cookieFor('owner')
  staff = await cookieFor('staff')
})

describe('module switches', () => {
  // A route that belongs to a module, behind the real guard, the way a later phase will declare one.
  const withModuleRoute = router()
    .basePath('/api')
    .use('*', guard)
    .get('/handbook-probe', allow({ role: 'staff', module: 'handbook' }), (c) => c.json({ ok: true }))

  afterAll(() => useApp(null))

  it("hide the module's routes while it is off and bring them back when it is on", async () => {
    useApp(withModuleRoute)
    expect((await call('/api/handbook-probe', { cookie: staff })).status).toBe(200)

    useApp(null)
    const current = (await settings()).business.modules
    const off = await put('/api/settings/modules', { modules: current.filter((id) => id !== 'handbook') })
    expect(off.status).toBe(200)

    useApp(withModuleRoute)
    for (const cookie of [staff, owner]) {
      const hidden = await call('/api/handbook-probe', { cookie })
      expect(hidden.status).toBe(404)
      expect(await errorCode(hidden)).toBe('module_off')
    }

    useApp(null)
    await put('/api/settings/modules', { modules: current })
    useApp(withModuleRoute)
    expect((await call('/api/handbook-probe', { cookie: staff })).status).toBe(200)
    useApp(null)
  })

  it('switch off what depends on a module along with it', async () => {
    const response = await put('/api/settings/modules', { modules: ['time_off', 'trades', 'hours', 'handbook'] })
    expect(await response.json()).toEqual({ modules: ['handbook'] })
    const bootstrap: { business: { modules: string[] } } = await (await call('/api/bootstrap', { cookie: owner })).json()
    expect(bootstrap.business.modules).toEqual(['handbook'])
    expect(await auditActions()).toContain('business.modules_changed')
    await seedBusiness()
  })

  it('reject a module that does not exist', async () => {
    expect((await put('/api/settings/modules', { modules: ['inventory'] })).status).toBe(400)
  })
})

describe('business settings', () => {
  it('change the name, time zone, week start and pay period', async () => {
    const response = await put('/api/settings/business', {
      name: 'Renamed Shop',
      timeZone: 'Europe/London',
      weekStart: 0,
      payPeriod: 'semimonthly',
      payPeriodAnchor: '2026-01-05',
    })
    expect(response.status).toBe(200)
    expect((await settings()).business).toMatchObject({
      name: 'Renamed Shop',
      timeZone: 'Europe/London',
      weekStart: 0,
      payPeriod: 'semimonthly',
      // A twice-monthly period follows the calendar, so the anchor is dropped.
      payPeriodAnchor: null,
    })
    expect(await auditActions()).toContain('business.updated')
  })

  it('refuse a time zone the runtime does not know and a two-weekly period with no anchor', async () => {
    const response = await put('/api/settings/business', {
      name: 'Shop',
      timeZone: 'Central',
      weekStart: 1,
      payPeriod: 'biweekly',
      payPeriodAnchor: null,
    })
    expect(response.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await response.json()
    expect(Object.keys(body.error.fields).toSorted()).toEqual(['payPeriodAnchor', 'timeZone'])
  })
})

describe('locations', () => {
  it('are added, edited and archived, and a business keeps at least one', async () => {
    const first = await post('/api/settings/locations', { name: 'Main Street', address: '100 Example Street', hours: weekdays })
    expect(first.status).toBe(201)
    const { id: mainId }: { id: string } = await first.json()
    const second = await post('/api/settings/locations', { name: 'Riverside', hours: [] })
    const { id: riverId }: { id: string } = await second.json()

    const edited = await put(`/api/settings/locations/${mainId}`, {
      name: 'Main St',
      address: '',
      pastMidnight: true,
      hours: [{ weekday: 5, opens: 1020, closes: 120 }],
    })
    expect(edited.status).toBe(200)
    expect((await settings()).locations).toMatchObject([
      { id: mainId, name: 'Main St', address: null, hours: [{ weekday: 5, opens: 1020, closes: 120 }], archived: false },
      { id: riverId, name: 'Riverside', hours: [], archived: false },
    ])

    expect((await remove(`/api/settings/locations/${riverId}`)).status).toBe(200)
    const last = await remove(`/api/settings/locations/${mainId}`)
    expect(last.status).toBe(409)
    expect(await errorCode(last)).toBe('last_location')

    const everyday: WorkplaceResponse = await (await call('/api/workplace', { cookie: staff })).json()
    expect(everyday.locations.map((location) => location.name)).toEqual(['Main St'])
    expect((await settings()).locations.find((location) => location.id === riverId)?.archived).toBe(true)
  })

  it('refuse a closing time before the opening time unless the place is open past midnight', async () => {
    const response = await post('/api/settings/locations', { name: 'Late', hours: [{ weekday: 5, opens: 1020, closes: 120 }] })
    expect(response.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await response.json()
    expect(body.error.fields).toHaveProperty(['hours.0.closes'])
  })

  it('answer 404 for a location that does not exist', async () => {
    expect((await put('/api/settings/locations/none', { name: 'X', hours: [] })).status).toBe(404)
    expect((await remove('/api/settings/locations/none')).status).toBe(404)
  })
})

describe('shift templates', () => {
  it('are added, edited and removed', async () => {
    const added = await post('/api/settings/shift-templates', { name: 'Opening', starts: 480, ends: 780 })
    expect(added.status).toBe(201)
    const { id }: { id: string } = await added.json()
    expect((await put(`/api/settings/shift-templates/${id}`, { name: 'Open', starts: 450, ends: 780 })).status).toBe(200)
    expect((await settings()).shiftTemplates).toMatchObject([{ id, name: 'Open', starts: 450, ends: 780, locationId: null }])

    expect((await remove(`/api/settings/shift-templates/${id}`)).status).toBe(200)
    expect((await remove(`/api/settings/shift-templates/${id}`)).status).toBe(404)
    expect((await settings()).shiftTemplates).toEqual([])
  })

  it('are offered every day unless days are chosen', async () => {
    const everyDay = await post('/api/settings/shift-templates', { name: 'Opening', starts: 480, ends: 780 })
    const { id }: { id: string } = await everyDay.json()
    expect((await settings()).shiftTemplates).toMatchObject([{ id, weekdays: [0, 1, 2, 3, 4, 5, 6] }])

    expect((await put(`/api/settings/shift-templates/${id}`, { name: 'Opening', starts: 480, ends: 780, weekdays: [6] })).status).toBe(200)
    expect((await settings()).shiftTemplates).toMatchObject([{ id, weekdays: [6] }])

    const weekends = await post('/api/settings/shift-templates', { name: 'Brunch', starts: 600, ends: 900, weekdays: [6, 0] })
    const brunch: { id: string } = await weekends.json()
    expect((await settings()).shiftTemplates).toContainEqual(expect.objectContaining({ id: brunch.id, weekdays: [0, 6] }))
  })

  it('refuse a set of days that is empty, repeats a day or names no weekday', async () => {
    for (const days of [[], [1, 1], [7]]) {
      const response = await post('/api/settings/shift-templates', { name: 'Odd', starts: 480, ends: 600, weekdays: days })
      expect(response.status, JSON.stringify(days)).toBe(400)
    }
    expect((await settings()).shiftTemplates.map((template) => template.name)).not.toContain('Odd')
  })

  it('must have a length and a real location', async () => {
    expect((await post('/api/settings/shift-templates', { name: 'Zero', starts: 480, ends: 480 })).status).toBe(400)
    const nowhere = await post('/api/settings/shift-templates', { name: 'Lost', locationId: 'none', starts: 480, ends: 600 })
    expect(nowhere.status).toBe(400)
  })
})

describe('special days', () => {
  it('hold a closure or other hours, once per date and place', async () => {
    const closed = await post('/api/settings/special-days', { date: '2099-12-25', label: 'Closed for the holiday', closed: true })
    expect(closed.status).toBe(201)
    const { id }: { id: string } = await closed.json()

    const again = await post('/api/settings/special-days', { date: '2099-12-25', label: 'Again', closed: true })
    expect(again.status).toBe(409)
    expect(await errorCode(again)).toBe('duplicate')

    const short = await put(`/api/settings/special-days/${id}`, {
      date: '2099-12-24',
      label: 'Holiday hours',
      closed: false,
      opens: 600,
      closes: 840,
    })
    expect(short.status).toBe(200)
    const everyday: WorkplaceResponse = await (await call('/api/workplace', { cookie: staff })).json()
    expect(everyday.specialDays).toMatchObject([{ id, date: '2099-12-24', label: 'Holiday hours', opens: 600, closes: 840 }])

    expect((await remove(`/api/settings/special-days/${id}`)).status).toBe(200)
  })

  it('need both times unless the day is closed, and a real date', async () => {
    const response = await post('/api/settings/special-days', { date: '2099-02-30', label: 'Odd', closed: false, opens: 600 })
    expect(response.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await response.json()
    expect(Object.keys(body.error.fields).toSorted()).toEqual(['closes', 'date'])
  })

  it('leave past days out of the everyday view and keep them in settings', async () => {
    await post('/api/settings/special-days', { date: '2020-01-01', label: 'Long ago', closed: true })
    const everyday: WorkplaceResponse = await (await call('/api/workplace', { cookie: staff })).json()
    expect(everyday.specialDays.map((day) => day.label)).not.toContain('Long ago')
    expect((await settings()).specialDays.map((day) => day.label)).toContain('Long ago')
  })
})

describe('the week start', () => {
  const business = (weekStart: number) => ({
    name: 'Shop With Weeks',
    timeZone: 'America/Chicago',
    weekStart,
    payPeriod: 'weekly',
    payPeriodAnchor: '2026-01-05',
  })

  it('can change until the first week is built, and is refused after', async () => {
    expect((await put('/api/settings/business', business(1))).status).toBe(200)

    const place = (await settings()).locations.find((location) => !location.archived)
    const shift = await post('/api/schedule/shifts', { locationId: place?.id, personId: 'per-staff@example.com', date: '2099-06-01', starts: 540, ends: 1020 })
    expect(shift.status).toBe(201)

    const refused = await put('/api/settings/business', business(0))
    expect(refused.status).toBe(409)
    const body: { error: { fields: Record<string, string> } } = await refused.json()
    expect(Object.keys(body.error.fields)).toEqual(['weekStart'])
    expect((await settings()).business.weekStart).toBe(1)

    const renamed = await put('/api/settings/business', { ...business(1), name: 'Shop Renamed Again' })
    expect(renamed.status).toBe(200)
    expect((await settings()).business).toMatchObject({ name: 'Shop Renamed Again', weekStart: 1 })
  })

  it('queues no calendar changes when a new week start is refused', async () => {
    const place = (await settings()).locations.find((location) => !location.archived)
    await env.DB.batch([
      env.DB.prepare("INSERT INTO calendar_account (id, email, refresh_token) VALUES (1, 'calendars@example.com', 'sealed')"),
      env.DB.prepare("INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES ('wk-later', ?, '2099-07-06', 'published', '2031-01-01T00:00:00Z')").bind(place?.id),
      env.DB.prepare("INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES ('shift-later', 'wk-later', 'per-staff@example.com', '2099-07-06', 540, 1020)"),
    ])
    try {
      const refused = await put('/api/settings/business', { ...business(0), name: 'Shop Never Renamed' })
      expect(refused.status).toBe(409)
      const queued = await env.DB.prepare('SELECT count(*) AS total FROM sync_outbox').first<{ total: number }>()
      expect(queued?.total).toBe(0)

      expect((await put('/api/settings/business', { ...business(1), name: 'Shop Renamed Once More' })).status).toBe(200)
      const requeued = await env.DB.prepare("SELECT count(*) AS total FROM sync_outbox WHERE kind = 'shift' AND subject_id = 'shift-later'").first<{ total: number }>()
      expect(requeued?.total).toBe(1)
    } finally {
      await env.DB.batch([env.DB.prepare('DELETE FROM sync_outbox'), env.DB.prepare('DELETE FROM calendar_account')])
    }
  })
})

describe('anyone below owner', () => {
  it('cannot read or change settings, and can still read the workplace', async () => {
    for (const cookie of [staff, await cookieFor('manager')]) {
      expect((await call('/api/settings', { cookie })).status).toBe(403)
      expect((await call('/api/settings/modules', { method: 'PUT', cookie, body: { modules: [] } })).status).toBe(403)
      expect((await call('/api/settings/business', { method: 'PUT', cookie, body: {} })).status).toBe(403)
      expect((await call('/api/settings/locations', { method: 'POST', cookie, body: { name: 'X', hours: [] } })).status).toBe(403)
      expect((await call('/api/workplace', { cookie })).status).toBe(200)
    }
  })
})

describe('archiving locations', () => {
  const addPlace = async (name: string): Promise<string> => ((await (await post('/api/settings/locations', { name, hours: [] })).json()) as { id: string }).id
  const active = async () => (await settings()).locations.filter((location) => !location.archived).map((location) => location.id)

  it('signs out its shared devices for good, so restoring it brings none back', async () => {
    await addPerson('manager@example.com', 'manager')
    const popUp = await addPlace('Pop-up')
    const tablet = (await enrol('manager@example.com', popUp)).cookie
    expect((await call('/api/workplace', { cookie: tablet })).status).toBe(200)

    expect((await remove(`/api/settings/locations/${popUp}`)).status).toBe(200)
    expect((await put(`/api/settings/locations/${popUp}`, { name: 'Pop-up', hours: [] })).status).toBe(200)

    expect((await call('/api/workplace', { cookie: tablet })).status).toBe(401)
  })

  it('keeps the shared devices of a location whose archive is refused', async () => {
    const only = await addPlace('Only Place')
    await env.DB.prepare('UPDATE location SET archived_at = ?1 WHERE archived_at IS NULL AND id <> ?2').bind(new Date().toISOString(), only).run()
    const tablet = (await enrol('manager@example.com', only)).cookie
    expect((await remove(`/api/settings/locations/${only}`)).status).toBe(409)
    expect((await call('/api/workplace', { cookie: tablet })).status).toBe(200)
  })

  it('keeps one location when the others are archived at the same moment', async () => {
    const kept = await addPlace('Harbour')
    raceBeforeBatch(/^update "?location"?/i, () =>
      env.DB.prepare('UPDATE location SET archived_at = ?1 WHERE archived_at IS NULL AND id <> ?2').bind(new Date().toISOString(), kept).run(),
    )
    try {
      const refused = await remove(`/api/settings/locations/${kept}`)
      expect(refused.status).toBe(409)
      expect(await errorCode(refused)).toBe('last_location')
    } finally {
      useApp(null)
    }
    expect(await active()).toEqual([kept])
  })
})
