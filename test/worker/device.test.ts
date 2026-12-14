import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { BootstrapResponse, DayResponse, DevicePeopleResponse, WorkplaceResponse } from '../../src/shared/api.ts'
import { MODULES } from '../../src/shared/modules.ts'
import { api } from '../../src/worker/api.ts'
import { declaredRoutes } from '../../src/worker/auth/guard.ts'
import { addPerson, call, codeOf, errorCode, migrate, seedBusiness, signIn } from './support.ts'
import {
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
} from './device-support.ts'

/**
 * Every route a shared device may call. Adding a route here is an access
 * decision: a device is the shop's tablet, usable by whoever is at the
 * counter, so it must never reach anything a manager or owner does,
 * settings, people, anyone's hours, or exports.
 */
const DEVICE_ROUTES = {
  'GET /api/workplace': 'read',
  'GET /api/schedule/week': 'read',
  'GET /api/handbook': 'read',
  'GET /api/handbook/:id': 'read',
  'GET /api/tasks/today': 'read',
  'PUT /api/tasks/checklist-items/:id': 'act',
  'PUT /api/tasks/:id': 'act',
  'GET /api/device/people': 'device only',
  'POST /api/device/unlock': 'device only',
  'POST /api/device/lock': 'device only',
} as const

const routes = declaredRoutes(api)
const key = (route: { method: string; path: string }) => `${route.method} ${route.path}`

let manager = ''
let casey = { id: '', cookie: '' }
let device = ''
const CASEY_PIN = '5207'

function request(route: { method: string; path: string }, cookie: string) {
  const path = route.path.replace(/:[A-Za-z]+/g, 'none')
  const sendsBody = !['GET', 'HEAD', 'DELETE'].includes(route.method)
  return call(path, { method: route.method, cookie, body: sendsBody ? {} : undefined })
}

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
      open.map((route) => [key(route), route.access && 'deviceOnly' in route.access ? 'device only' : (route.access as { device: string }).device]),
    )
    expect(declared).toEqual(DEVICE_ROUTES)
  })

  it.each(routes.filter((route) => route.access && !('public' in route.access)).map((route) => [key(route), route] as const))(
    '%s answers a device without a PIN as declared',
    async (name, route) => {
      const response = await request(route, device)
      const code = await codeOf(response)
      const declared = DEVICE_ROUTES[name as keyof typeof DEVICE_ROUTES]
      if (!declared) {
        expect(response.status, name).toBe(403)
        expect(code, name).toBe('device_forbidden')
      } else if (declared === 'act') {
        expect(response.status, name).toBe(403)
        expect(code, name).toBe('pin_required')
      } else {
        expect([401, 403], `${name} answered ${response.status} ${code}`).not.toContain(response.status)
      }
    },
  )

  it('lets an act route through once a PIN is entered, and nothing else that was refused', async () => {
    await unlocked(device, casey.id, CASEY_PIN)
    for (const route of routes) {
      if (!route.access || 'public' in route.access) continue
      const response = await request(route, device)
      const declared = DEVICE_ROUTES[key(route) as keyof typeof DEVICE_ROUTES]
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

  it('sets a secure, HttpOnly, SameSite cookie, sends no token in the body, and ends the manager’s session on that browser', async () => {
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
})

async function auditCount(action: string) {
  return (await env.DB.prepare('SELECT count(*) AS n FROM audit_event WHERE action = ?').bind(action).first<{ n: number }>())?.n ?? 0
}

describe('a device session', () => {
  it('starts as the device, with no person and only its own modules', async () => {
    const boot: BootstrapResponse = await (await call('/api/bootstrap', { cookie: device })).json()
    expect(boot.viewer).toBeNull()
    expect(boot.device).toMatchObject({ name: 'Counter tablet', locationId: MAIN, locationName: 'Main Street' })
    expect(boot.business?.modules).toEqual(['schedule', 'tasks', 'handbook', 'shared_devices'])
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
    const before = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, body: { done: true } })
    expect(before.status).toBe(403)
    expect(await errorCode(before)).toBe('pin_required')

    await unlocked(device, casey.id, CASEY_PIN)
    const ticked = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, body: { done: true } })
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
    const expired = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, body: { done: false } })
    expect(await errorCode(expired)).toBe('pin_required')

    await unlocked(device, casey.id, CASEY_PIN)
    await call('/api/device/lock', { method: 'POST', cookie: device })
    const locked = await call(`/api/tasks/checklist-items/${item}`, { method: 'PUT', cookie: device, body: { done: false } })
    expect(await errorCode(locked)).toBe('pin_required')
  })

  it('never asks for a PIN on a person’s own session', async () => {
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

    const next = await call('/api/tasks/today', { cookie: `${enrolled.cookie}; ${casey.cookie}` })
    expect(next.status).toBe(401)
    expect(setCookieHeader(next, DEVICE_COOKIE)).toMatch(/Max-Age=0/i)
    expect(await auditCount('device.revoked')).toBe(1)
  })

  it('is for managers and owners only', async () => {
    const response = await call('/api/devices/none', { method: 'DELETE', cookie: casey.cookie })
    expect(response.status).toBe(403)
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
