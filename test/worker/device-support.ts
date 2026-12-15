import { env } from 'cloudflare:workers'
import { expect } from 'vitest'
import type { UnlockResponse } from '../../src/shared/api.ts'
import { addDays, todayIn } from '../../src/shared/time.ts'
import { addPerson, call, signIn } from './support.ts'

export const DEVICE_COOKIE = '__Host-backroom_device'
export const ZONE = 'America/Chicago'
export const MAIN = 'loc-main'
export const SIDE = 'loc-side'

export const today = () => todayIn(ZONE)
export const yesterday = () => addDays(today(), -1)

export async function addLocations() {
  await env.DB.prepare(
    "INSERT INTO location (id, name, position) VALUES ('loc-main', 'Main Street', 0), ('loc-side', 'Riverside', 1) ON CONFLICT DO NOTHING",
  ).run()
}

/** A person with a session of their own, as `name=value`. */
export async function personWithCookie(email: string, role: 'staff' | 'manager' | 'owner' = 'staff') {
  const id = await addPerson(email, role)
  const { cookie } = await signIn(email)
  if (!cookie) throw new Error(`Could not sign in as ${email}`)
  return { id, cookie }
}

export async function publishShift(personId: string, date: string, locationId = MAIN) {
  const weekId = `${locationId}_${date}`
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO schedule_week (id, location_id, week_start, state, published_at) VALUES (?, ?, ?, 'published', '2031-01-01T00:00:00Z') ON CONFLICT DO NOTHING",
    ).bind(weekId, locationId, date),
    env.DB.prepare('INSERT INTO shift (id, week_id, person_id, date, starts, ends) VALUES (?, ?, ?, ?, 0, 1439) ON CONFLICT DO NOTHING').bind(
      `shift-${personId}-${date}-${locationId}`,
      weekId,
      personId,
      date,
    ),
  ])
}

export function setCookieHeader(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`))
}

/**
 * Enrols a browser as a shared device through the real route, signed in as
 * the manager on that browser first, and returns the device cookie as
 * `name=value` and the manager session it replaced.
 */
export async function enrol(managerEmail: string, locationId = MAIN, name = 'Counter tablet') {
  const { cookie: managerCookie } = await signIn(managerEmail)
  if (!managerCookie) throw new Error(`Could not sign in as ${managerEmail}`)
  const response = await call('/api/devices', { method: 'POST', cookie: managerCookie, body: { name, locationId } })
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(201)
  const header = setCookieHeader(response, DEVICE_COOKIE)
  if (!header) throw new Error('No device cookie was set')
  const [pair = ''] = header.split(';')
  return { cookie: pair, header, response, managerCookie }
}

export async function setPin(cookie: string, pin: string) {
  return call('/api/pin', { method: 'PUT', cookie, body: { pin } })
}

export async function unlock(deviceCookie: string, personId: string, pin: string) {
  return call('/api/device/unlock', { method: 'POST', cookie: deviceCookie, body: { personId, pin } })
}

export async function actingUntil() {
  return (await env.DB.prepare('SELECT acting_until AS until FROM device ORDER BY rowid LIMIT 1').first<{ until: string | null }>())?.until ?? null
}

export async function unlocked(deviceCookie: string, personId: string, pin: string): Promise<UnlockResponse> {
  const response = await unlock(deviceCookie, personId, pin)
  expect(response.status, JSON.stringify(await response.clone().json())).toBe(200)
  return response.json()
}
