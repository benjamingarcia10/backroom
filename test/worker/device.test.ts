import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { BootstrapResponse, DayResponse, DevicePeopleResponse, WorkplaceResponse } from '../../src/shared/api.ts'
import { ACTING_HEADER } from '../../src/shared/domain.ts'
import { MODULES } from '../../src/shared/modules.ts'
import { api } from '../../src/worker/api.ts'
import { declaredRoutes } from '../../src/worker/auth/guard.ts'
import { addPerson, call, codeOf, errorCode, migrate, seedBusiness, SESSION_COOKIE, signIn } from './support.ts'
import {
  actingUntil,
  addLocations,
  DEVICE_COOKIE,
  enrol,
  MAIN,
  personWithCookie,
  publishShift,
  setCookieHeader,
  setPin,
  SIDE,
  today,
  unlock,
  unlocked,
  yesterday,
} from './device-support.ts'

/**
 * Every route a shared device may call. Adding a route here is an access
 * decision: a device is the shop's tablet, usable by whoever is at the
 * counter, so it must never reach anything a manager or owner does,
 * settings, people, anyone's hours, or exports. Of the shift log it reaches
 * only the acting person's own entries; trades are a personal decision made on
 * one's own phone, so no trade route is here.
 */
const DEVICE_ROUTES = {
  'GET /api/pulse': 'read',
  'GET /api/workplace': 'read',
  'GET /api/schedule/week': 'read',
  'GET /api/handbook': 'read',
  'GET /api/handbook/:id': 'read',
  'GET /api/tasks/today': 'read',
  'PUT /api/tasks/checklist-items/:id': 'act',
  'PUT /api/tasks/:id': 'act',
  'GET /api/log/today': 'act',
  'PUT /api/log/entries': 'act',
  'POST /api/log/stamps': 'act',
  'DELETE /api/log/stamps': 'act',
  'GET /api/device/people': 'device only',
  'POST /api/device/unlock': 'device only, nobody’s action',
  'POST /api/device/active': 'device only',
  'POST /api/device/lock': 'device only, nobody’s action',
} as const

/**
 * Every calendar route is refused on a device: connecting Google, the OAuth
 * callback, resync and status are the owner's, on their own browser.
 */
const CALENDAR_ROUTES_REFUSED = [
  'GET /api/calendar',
  'POST /api/calendar/connect',
  'GET /api/calendar/callback',
  'POST /api/calendar/resync',
  'POST /api/calendar/left-behind/clear',
  'POST /api/calendar/disconnect',
]

/** Importing schedule history is the owner's, on their own browser. Every import route is refused on a device. */
const IMPORT_ROUTES_REFUSED = ['GET /api/import', 'POST /api/import/preview', 'POST /api/import/commit']

const routes = declaredRoutes(api)
const key = (route: { method: string; path: string }) => `${route.method} ${route.path}`
const declaredFor = (route: { method: string; path: string }) => DEVICE_ROUTES[key(route) as keyof typeof DEVICE_ROUTES]

/** Every route through which a device changes something on someone’s behalf: each must name that person. */
const deviceWrites = routes.filter((route) => {
  const declared = declaredFor(route)
  return declared && declared !== 'device only, nobody’s action' && route.method !== 'GET'
})

let manager = ''
let casey = { id: '', cookie: '' }
let device = ''
const CASEY_PIN = '5207'

function request(route: { method: string; path: string }, cookie: string, headers?: Record<string, string>) {
  const path = route.path.replace(/:[A-Za-z]+/g, 'none')
  const sendsBody = !['GET', 'HEAD', 'DELETE'].includes(route.method)
  return call(path, { method: route.method, cookie, headers, body: sendsBody ? {} : undefined })
}

const as = (personId: string) => ({ [ACTING_HEADER]: personId })

async function checklistItemToday(): Promise<string> {
  const owner = (await signIn('owner@example.com')).cookie ?? ''
  const created = await call('/api/tasks/checklists', {
    method: 'POST',
    cookie: owner,
    body: { name: 'Opening', locationId: MAIN, weekdays: [0, 1, 2, 3, 4, 5, 6], items: [{ label: 'Unlock the front door' }] },
  })
  expect(created.status).toBe(201)
  const day: DayResponse = await (await call('/api/tasks/today', { cookie: device })).json()
  const item = day.locations[0]?.runs.find((run) => run.name === 'Opening')?.items[0]
  if (!item) throw new Error('No checklist item today')
  return item.id
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  await addLocations()
  await addPerson('owner@example.com', 'owner')
  manager = (await personWithCookie('manager@example.com', 'manager')).cookie
  casey = await personWithCookie('casey@example.com')
  await publishShift(casey.id, today())
  expect((await setPin(casey.cookie, CASEY_PIN)).status).toBe(200)
  device = (await enrol('manager@example.com')).cookie
})

describe('the route table for a shared device', () => {
  it('names exactly the routes listed above as open to a device', () => {
    const open = routes.filter((route) => route.access && ('deviceOnly' in route.access || ('device' in route.access && route.access.device)))
    const declared = Object.fromEntries(
      open.map((route) => {
        const access = route.access
        if (access && 'deviceOnly' in access) return [key(route), access.nobodys ? 'device only, nobody’s action' : 'device only']
        return [key(route), (access as { device: string }).device]
      }),
    )
    expect(declared).toEqual(DEVICE_ROUTES)
  })

  it('reads with GET wherever a device only reads', () => {
    for (const route of routes) if (declaredFor(route) === 'read') expect(route.method, key(route)).toBe('GET')
    expect(deviceWrites.map(key).toSorted()).toEqual([
      'DELETE /api/log/stamps',
      'POST /api/device/active',
      'POST /api/log/stamps',
      'PUT /api/log/entries',
      'PUT /api/tasks/:id',
      'PUT /api/tasks/checklist-items/:id',
    ])
  })

  it.each(routes.filter((route) => route.access && !('public' in route.access)).map((route) => [key(route), route] as const))(
    '%s answers a device without a PIN as declared',
    async (name, route) => {
      const response = await request(route, device)
      const code = await codeOf(response)
      const declared = declaredFor(route)
      if (!declared) {
        expect(response.status, name).toBe(403)
        expect(code, name).toBe('device_forbidden')
      } else if (deviceWrites.includes(route)) {
        expect(response.status, name).toBe(400)
        expect(code, name).toBe('acting_required')
      } else if (declared === 'act') {
        expect(response.status, name).toBe(403)
        expect(code, name).toBe('pin_required')
      } else {
        expect([401, 403], `${name} answered ${response.status} ${code}`).not.toContain(response.status)
      }
    },
  )

  it.each(deviceWrites.map((route) => [key(route), route] as const))(
    '%s refuses a device change that does not name the acting person, or names someone else',
    async (name, route) => {
      const other = await addPerson(`other-${route.method}-${route.path.replaceAll('/', '-')}@example.com`, 'staff')
      await unlocked(device, casey.id, CASEY_PIN)
      const until = await actingUntil()

      const unnamed = await request(route, device)
      expect(unnamed.status, name).toBe(400)
      expect(await errorCode(unnamed), name).toBe('acting_required')
      const misnamed = await request(route, device, as(other))
      expect(misnamed.status, name).toBe(409)
      expect(await errorCode(misnamed), name).toBe('acting_changed')
      expect(await actingUntil(), `${name} kept the turn alive for a refused request`).toBe(until)

      const named = await request(route, device, as(casey.id))
      const code = await codeOf(named)
      expect(named.status, name).not.toBe(401)
      expect(['acting_required', 'acting_changed', 'pin_required', 'device_forbidden', 'forbidden'], `${name} answered ${named.status} ${code}`).not.toContain(code)
      await call('/api/device/lock', { method: 'POST', cookie: device })
    },
  )

  it('refuses every trade route and the shift logâ€™s manager routes, even after an owner enters a PIN', async () => {
    const boss = await personWithCookie('quinn@example.com', 'owner')
    await publishShift(boss.id, today())
    expect((await setPin(boss.cookie, '8251')).status).toBe(200)
    await unlocked(device, boss.id, '8251')
    const managerLog = ['/api/log/day', '/api/log/trend', '/api/log/fields', '/api/log/field-order']
    const refused = routes.filter((route) => route.path.startsWith('/api/trades') || managerLog.some((path) => route.path.startsWith(path)))
    expect(refused.length).toBeGreaterThanOrEqual(14)
    for (const route of refused) {
      const response = await request(route, device)
      expect(response.status, key(route)).toBe(403)
      expect(await errorCode(response), key(route)).toBe('device_forbidden')
    }
    await call('/api/device/lock', { method: 'POST', cookie: device })
  })

  it('refuses every calendar route, the Google callback included, even after an owner enters a PIN', async () => {
    const calendarRoutes = routes.filter((route) => route.path.startsWith('/api/calendar')).map(key)
    expect(calendarRoutes.toSorted()).toEqual(CALENDAR_ROUTES_REFUSED.toSorted())
    // The owner the trade test above put on today's schedule with a PIN.
    const boss = await env.DB.prepare("SELECT id FROM person WHERE email = 'quinn@example.com'").first<{ id: string }>()
    if (!boss) throw new Error('No owner on the schedule')
    await unlocked(device, boss.id, '8251')
    for (const route of routes.filter((each) => CALENDAR_ROUTES_REFUSED.includes(key(each)))) {
      expect(route.access && ('device' in route.access || 'deviceOnly' in route.access) ? key(route) : null).toBeNull()
      const response = await request(route, device, as(boss.id))
      expect(response.status, key(route)).toBe(403)
      expect(await errorCode(response), key(route)).toBe('device_forbidden')
    }
    await call('/api/device/lock', { method: 'POST', cookie: device })
  })

  it('refuses every import route, even after an owner enters a PIN', async () => {
    const importRoutes = routes.filter((route) => route.path.startsWith('/api/import')).map(key)
    expect(importRoutes.toSorted()).toEqual(IMPORT_ROUTES_REFUSED.toSorted())
    const boss = await env.DB.prepare("SELECT id FROM person WHERE email = 'quinn@example.com'").first<{ id: string }>()
    if (!boss) throw new Error('No owner on the schedule')
    await unlocked(device, boss.id, '8251')
    for (const route of routes.filter((each) => IMPORT_ROUTES_REFUSED.includes(key(each)))) {
      expect(route.access && ('device' in route.access || 'deviceOnly' in route.access) ? key(route) : null).toBeNull()
      const response = await request(route, device, as(boss.id))
      expect(response.status, key(route)).toBe(403)
      expect(await errorCode(response), key(route)).toBe('device_forbidden')
    }
    await call('/api/device/lock', { method: 'POST', cookie: device })
  })

  it('lets an act route through once a PIN is entered, and nothing else that was refused', async () => {
    await unlocked(device, casey.id, CASEY_PIN)
    for (const route of routes) {
      if (!route.access || 'public' in route.access) continue
      const response = await request(route, device, as(casey.id))
      const declared = declaredFor(route)
      if (declared) expect([401, 403], key(route)).not.toContain(response.status)
      else expect(await errorCode(response), key(route)).toBe('device_forbidden')
    }
  })
})

describe('enrolling a device', () => {
  it('is for managers and owners only', async () => {
    const response = await call('/api/devices', { method: 'POST', cookie: casey.cookie, body: { name: 'Tablet', locationId: MAIN } })
    expect(response.status).toBe(403)
  })

  it('sets a secure, HttpOnly, SameSite cookie, sends no token in the body, and ends the managerâ€™s session on that browser', async () => {
    const enrolled = await enrol('manager@example.com', MAIN, 'Back office tablet')
    expect(enrolled.header).toMatch(/HttpOnly/i)
    expect(enrolled.header).toMatch(/Secure/i)
    expect(enrolled.header).toMatch(/SameSite=Strict/i)
    const token = enrolled.cookie.split('=')[1] ?? ''
    expect(JSON.stringify(await enrolled.response.json())).not.toContain(token)
    expect(enrolled.response.headers.get('location')).toBeNull()

    const stored = await env.DB.prepare('SELECT count(*) AS n FROM device WHERE token_hash = ?').bind(token).first<{ n: number }>()
    expect(stored?.n).toBe(0)
    expect((await call('/api/workplace', { cookie: enrolled.managerCookie })).status).toBe(401)
    expect(await auditCount('device.enrolled')).toBeGreaterThan(0)
  })

  it('needs a location that exists', async () => {
    const response = await call('/api/devices', { method: 'POST', cookie: manager, body: { name: 'Tablet', locationId: 'nowhere' } })
    expect(response.status).toBe(404)
  })

  it('sets the cookie Secure and bound to the host on a custom domain served over plain http too', async () => {
    const base = 'http://shop.example'
    const { cookie } = await signIn('manager@example.com', { base })
    const response = await call('/api/devices', { method: 'POST', base, cookie: cookie ?? '', body: { name: 'Plain http tablet', locationId: MAIN } })
    expect(response.status).toBe(201)
    expect(setCookieHeader(response, DEVICE_COOKIE)).toMatch(/; Secure(;|$)/i)
  })
})

async function auditCount(action: string) {
  return (await env.DB.prepare('SELECT count(*) AS n FROM audit_event WHERE action = ?').bind(action).first<{ n: number }>())?.n ?? 0
}

describe('a device session', () => {
  it('starts as the device, with no person and only its own modules', async () => {
    const boot: BootstrapResponse = await (await call('/api/bootstrap', { cookie: device })).json()
    expect(boot.viewer).toBeNull()
    expect(boot.device).toMatchObject({ name: 'Counter tablet', locationId: MAIN, locationName: 'Main Street' })
    expect(boot.business?.modules).toEqual(['schedule', 'tasks', 'shift_log', 'handbook', 'shared_devices'])
  })

  it('lists only the names of people who may work here today, and nothing else about them', async () => {
    const away = await personWithCookie('rowan@example.com')
    await publishShift(away.id, today(), SIDE)
    expect((await setPin(away.cookie, '3962')).status).toBe(200)
    const noPin = await addPerson('sky@example.com', 'staff')
    await publishShift(noPin, today())

    const listed: DevicePeopleResponse = await (await call('/api/device/people', { cookie: device })).json()
    const names = listed.people.map((entry) => entry.displayName)
    expect(names).toContain('casey')
    expect(names).not.toContain('rowan')
    expect(names).not.toContain('sky')
    expect(Object.keys(listed.people[0] ?? {}).toSorted()).toEqual(['displayName', 'personId'])
  })

  it('lists managers and owners only when they work here, and takes no PIN from one who does not', async () => {
    const elsewhere = await personWithCookie('harper@example.com', 'manager')
    await publishShift(elsewhere.id, today(), SIDE)
    expect((await setPin(elsewhere.cookie, '4073')).status).toBe(200)
    const nowhere = await personWithCookie('jules@example.com', 'owner')
    expect((await setPin(nowhere.cookie, '5184')).status).toBe(200)
    const here = await personWithCookie('blair@example.com', 'manager')
    await publishShift(here.id, today())
    expect((await setPin(here.cookie, '6295')).status).toBe(200)

    const listed: DevicePeopleResponse = await (await call('/api/device/people', { cookie: device })).json()
    const names = listed.people.map((entry) => entry.displayName)
    expect(names).toContain('blair')
    expect(names).not.toContain('harper')
    expect(names).not.toContain('jules')

    for (const [person, pin] of [
      [elsewhere, '4073'],
      [nowhere, '5184'],
    ] as const) {
      const response = await unlock(device, person.id, pin)
      expect(response.status).toBe(403)
      expect(await errorCode(response)).toBe('pin_wrong')
    }
    await unlocked(device, here.id, '6295')
    await call('/api/device/lock', { method: 'POST', cookie: device })
  })

  it('sees only its own location', async () => {
    const workplace: WorkplaceResponse = await (await call('/api/workplace', { cookie: device })).json()
    expect(workplace.locations.map((place) => place.id)).toEqual([MAIN])
    expect((await call(`/api/schedule/week?location=${SIDE}&date=${today()}`, { cookie: device })).status).toBe(403)
    expect((await call(`/api/schedule/week?location=${MAIN}&date=${today()}`, { cookie: device })).status).toBe(200)
    const day: DayResponse = await (await call('/api/tasks/today', { cookie: device })).json()
    expect(day.locations.map((place) => place.id)).toEqual([MAIN])
  })

  it('cannot open settings, hours, people or exports, even after a manager enters a PIN', async () => {
    const boss = await personWithCookie('morgan@example.com', 'owner')
    await publishShift(boss.id, today())
    expect((await setPin(boss.cookie, '8140')).status).toBe(200)
    await unlocked(device, boss.id, '8140')
    for (const path of ['/api/settings', '/api/hours?location=loc-main', '/api/hours/export', '/api/people', '/api/devices']) {
      const response = await call(path, { cookie: device })
      expect(response.status, path).toBe(403)
      expect(await errorCode(response), path).toBe('device_forbidden')
    }
    await call('/api/device/lock', { method: 'POST', cookie: device })
  })
})

describe('ticking on a device', () => {
  let item = ''

  beforeAll(async () => {
    item = await checklistItemToday()
  })

  it('asks for a PIN, then records the tick under that person and the device', async () => {
    await call('/api/device/lock', { method: 'POST', cookie: device })
    const before = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, headers: as(casey.id), body: { done: true } })
    expect(before.status).toBe(403)
    expect(await errorCode(before)).toBe('pin_required')

    await unlocked(device, casey.id, CASEY_PIN)
    const ticked = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, headers: as(casey.id), body: { done: true } })
    expect(ticked.status).toBe(200)
    const row = await env.DB.prepare('SELECT done_by AS doneBy FROM checklist_run_item WHERE id = ?').bind(item).first<{ doneBy: string }>()
    expect(row?.doneBy).toBe(casey.id)
    const logged = await env.DB.prepare(
      "SELECT actor_person_id AS actor, device_id AS device FROM audit_event WHERE action = 'checklist_item.ticked' AND entity_id = ?",
    )
      .bind(item)
      .first<{ actor: string; device: string | null }>()
    expect(logged?.actor).toBe(casey.id)
    expect(logged?.device).toBeTruthy()
  })

  it('asks again once the PIN entry has run out, and after Done', async () => {
    await unlocked(device, casey.id, CASEY_PIN)
    await env.DB.prepare("UPDATE device SET acting_until = '2000-01-01T00:00:00.000Z'").run()
    const expired = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, headers: as(casey.id), body: { done: false } })
    expect(await errorCode(expired)).toBe('pin_required')

    await unlocked(device, casey.id, CASEY_PIN)
    await call('/api/device/lock', { method: 'POST', cookie: device })
    const locked = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, headers: as(casey.id), body: { done: false } })
    expect(await errorCode(locked)).toBe('pin_required')
  })

  it('gives a managerâ€™s PIN only staff rights: no ticking or completing on a day they have no shift here', async () => {
    const lead = await personWithCookie('avery@example.com', 'manager')
    await publishShift(lead.id, yesterday())
    expect((await setPin(lead.cookie, '7306')).status).toBe(200)
    const created = await call('/api/tasks', { method: 'POST', cookie: lead.cookie, body: { title: 'Count the float', locationId: MAIN, date: today() } })
    expect(created.status).toBe(201)
    const { task } = (await created.json()) as { task: { id: string } }

    await unlocked(device, lead.id, '7306')
    for (const [path, body] of [
      [`/api/tasks/checklist-items/${item}`, { done: true }],
      [`/api/tasks/${task.id}`, { done: true }],
    ] as const) {
      const refused = await call(path, { method: 'PUT', cookie: device, headers: as(lead.id), body })
      expect(refused.status, path).toBe(403)
      expect(await errorCode(refused), path).toBe('not_on_shift')
    }
    await call('/api/device/lock', { method: 'POST', cookie: device })

    for (const [path, body] of [
      [`/api/tasks/checklist-items/${item}`, { done: true }],
      [`/api/tasks/${task.id}`, { done: true }],
    ] as const) {
      expect((await call(path, { method: 'PUT', cookie: lead.cookie, body })).status, path).toBe(200)
    }
  })

  it('never asks for a PIN on a personâ€™s own session', async () => {
    const response = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: casey.cookie, body: { done: false } })
    expect(response.status).toBe(200)
  })
})

describe('revoking a device', () => {
  it('signs it out on its next request, even when it also holds a personal session', async () => {
    const enrolled = await enrol('manager@example.com', MAIN, 'Spare tablet')
    const listed = (await (await call('/api/devices', { cookie: manager })).json()) as { devices: { id: string; name: string }[] }
    const spare = listed.devices.find((entry) => entry.name === 'Spare tablet')
    expect(spare).toBeDefined()

    const revoked = await call(`/api/devices/${spare?.id}`, { method: 'DELETE', cookie: manager })
    expect(revoked.status).toBe(200)

    const someone = await personWithCookie('ellis@example.com')
    const next = await call('/api/tasks/today', { cookie: `${enrolled.cookie}; ${someone.cookie}` })
    expect(next.status).toBe(401)
    expect(setCookieHeader(next, DEVICE_COOKIE)).toMatch(/Max-Age=0/i)
    expect(setCookieHeader(next, SESSION_COOKIE)).toMatch(/Max-Age=0/i)
    expect((await call('/api/tasks/today', { cookie: someone.cookie })).status).toBe(401)
    expect(await auditCount('device.revoked')).toBe(1)
  })

  it('is for managers and owners only', async () => {
    const response = await call('/api/devices/none', { method: 'DELETE', cookie: casey.cookie })
    expect(response.status).toBe(403)
  })
})

describe('a browser is a shared device or someoneâ€™s own, never both', () => {
  async function revokedTablet(name: string) {
    const enrolled = await enrol('manager@example.com', MAIN, name)
    await env.DB.prepare("UPDATE device SET revoked_at = '2031-01-01T00:00:00.000Z', token_hash = NULL WHERE name = ?").bind(name).run()
    return enrolled.cookie
  }

  it('does not start a sign-in on a device browser', async () => {
    const start = await call('/api/auth/google/start', { cookie: device })
    expect(start.status).toBe(302)
    expect(start.headers.get('location')).toBe('/sign-in?error=shared_device')
    expect(start.headers.getSetCookie().filter((header) => header.includes('backroom_signin='))).toEqual([])
  })

  it('creates no personal session at the sign-in callback while a device cookie is present, live or dead', async () => {
    for (const cookie of [device, await revokedTablet('Lost tablet')]) {
      const attempt = await signIn('casey@example.com', { callbackCookie: cookie })
      expect(attempt.response.headers.get('location')).toBe('/sign-in?error=shared_device')
      expect(attempt.cookie).toBeNull()
    }
    expect((await call('/api/tasks/today', { cookie: device })).status).toBe(200)
  })

  it('ends a personal session found beside a live device cookie, and the device carries on', async () => {
    const someone = await personWithCookie('finley@example.com')
    const response = await call('/api/tasks/today', { cookie: `${device}; ${someone.cookie}` })
    expect(response.status).toBe(200)
    expect(setCookieHeader(response, DEVICE_COOKIE)).toBeUndefined()
    expect(setCookieHeader(response, SESSION_COOKIE)).toMatch(/Max-Age=0/i)
    expect((await call('/api/tasks/today', { cookie: someone.cookie })).status).toBe(401)
  })

  it('signs the browser out entirely when its device has expired', async () => {
    const enrolled = await enrol('manager@example.com', MAIN, 'Old tablet')
    await env.DB.prepare("UPDATE device SET expires_at = '2000-01-01T00:00:00.000Z' WHERE name = 'Old tablet'").run()
    const someone = await personWithCookie('kai@example.com')
    const response = await call('/api/bootstrap', { cookie: `${enrolled.cookie}; ${someone.cookie}` })
    const boot: BootstrapResponse = await response.json()
    expect(boot.viewer).toBeNull()
    expect(boot.device).toBeNull()
    expect(setCookieHeader(response, DEVICE_COOKIE)).toMatch(/Max-Age=0/i)
    expect(setCookieHeader(response, SESSION_COOKIE)).toMatch(/Max-Age=0/i)
    expect((await call('/api/tasks/today', { cookie: someone.cookie })).status).toBe(401)
  })
})

describe('a switched-off module', () => {
  it('signs every device out, and they come back when it is on again', async () => {
    await seedBusiness(MODULES.filter((id) => id !== 'shared_devices'))
    try {
      expect((await call('/api/tasks/today', { cookie: device })).status).toBe(401)
      expect((await unlock(device, casey.id, CASEY_PIN)).status).toBe(401)
    } finally {
      await seedBusiness()
    }
    expect((await call('/api/tasks/today', { cookie: device })).status).toBe(200)
  })
})
