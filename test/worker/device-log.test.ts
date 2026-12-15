import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { LogFieldSaved, LogFieldView, LogTodayResponse, StillActingResponse } from '../../src/shared/api.ts'
import { ACTING_HEADER } from '../../src/shared/domain.ts'
import { addPerson, call, errorCode, migrate, seedBusiness } from './support.ts'
import { addLocations, enrol, MAIN, personWithCookie, publishShift, setPin, SIDE, today, unlocked, yesterday } from './device-support.ts'

let manager = ''
let device = ''
let count: LogFieldView
let arrivals: LogFieldView
let casey = { id: '', cookie: '' }
let blair = { id: '', cookie: '' }
const CASEY_PIN = '5207'
const BLAIR_PIN = '6295'

async function addField(body: Record<string, unknown>) {
  const response = await call('/api/log/fields', { method: 'POST', cookie: manager, body })
  expect(response.status).toBe(201)
  return ((await response.json()) as LogFieldSaved).field
}

const entry = (cookie: string, body: Record<string, unknown>, headers?: Record<string, string>) =>
  call('/api/log/entries', { method: 'PUT', cookie, headers, body: { fieldId: count.id, locationId: MAIN, date: today(), ...body } })

const stamp = (method: 'POST' | 'DELETE', cookie: string, body: Record<string, unknown> = {}) =>
  call('/api/log/stamps', { method, cookie, body: { fieldId: arrivals.id, locationId: MAIN, date: today(), at: new Date().toISOString(), ...body } })

const lock = () => call('/api/device/lock', { method: 'POST', cookie: device })

async function storedValue(personId: string, date = today(), locationId = MAIN) {
  const row = await env.DB.prepare('SELECT value, updated_by AS updatedBy FROM log_entry WHERE field_id = ? AND person_id = ? AND date = ? AND location_id = ?')
    .bind(count.id, personId, date, locationId)
    .first<{ value: string; updatedBy: string }>()
  return row ? { value: JSON.parse(row.value) as unknown, updatedBy: row.updatedBy } : null
}

async function actingUntil() {
  return (await env.DB.prepare('SELECT acting_until AS until FROM device').first<{ until: string | null }>())?.until ?? null
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  await addLocations()
  await addPerson('owner@example.com', 'owner')
  manager = (await personWithCookie('manager@example.com', 'manager')).cookie
  count = await addField({ label: 'Float', kind: 'number' })
  arrivals = await addField({ label: 'Deliveries', kind: 'times' })
  casey = await personWithCookie('casey@example.com')
  blair = await personWithCookie('blair@example.com', 'manager')
  for (const person of [casey, blair]) await publishShift(person.id, today())
  await publishShift(blair.id, today(), SIDE)
  expect((await setPin(casey.cookie, CASEY_PIN)).status).toBe(200)
  expect((await setPin(blair.cookie, BLAIR_PIN)).status).toBe(200)
  device = (await enrol('manager@example.com')).cookie
})

describe('the shift log on a shared device', () => {
  it('gives a manager’s PIN staff rights: their own entry on their own shift here, and nobody else’s', async () => {
    await unlocked(device, blair.id, BLAIR_PIN)

    const theirs = await entry(device, { personId: casey.id, value: 40 })
    expect(theirs.status).toBe(403)
    expect(await errorCode(theirs)).toBe('not_yours')
    const theirStamp = await stamp('POST', device, { personId: casey.id })
    expect(await errorCode(theirStamp)).toBe('not_yours')

    const noShift = await entry(device, { date: yesterday(), value: 40 })
    expect(noShift.status).toBe(403)
    expect(await errorCode(noShift)).toBe('not_on_shift')

    const elsewhere = await entry(device, { locationId: SIDE, value: 40 })
    expect(elsewhere.status).toBe(403)
    expect(await errorCode(elsewhere)).toBe('not_on_shift')

    expect((await entry(device, { value: 40 })).status).toBe(200)
    expect(await storedValue(blair.id)).toEqual({ value: 40, updatedBy: blair.id })
    expect(await storedValue(casey.id)).toBeNull()
    expect(await storedValue(blair.id, yesterday())).toBeNull()
    await lock()
  })

  it('leaves the same manager their manager rights on their own session', async () => {
    expect((await entry(blair.cookie, { personId: casey.id, value: 12 })).status).toBe(200)
    expect(await storedValue(casey.id)).toEqual({ value: 12, updatedBy: blair.id })
    expect((await entry(blair.cookie, { date: yesterday(), value: 7 })).status).toBe(200)
    expect(await storedValue(blair.id, yesterday())).toEqual({ value: 7, updatedBy: blair.id })
  })

  it('shows the acting person’s own log at the device’s location only', async () => {
    expect((await entry(blair.cookie, { locationId: SIDE, value: 8 })).status).toBe(200)
    await unlocked(device, blair.id, BLAIR_PIN)
    const log: LogTodayResponse = await (await call('/api/log/today', { cookie: device })).json()
    expect(log.places.map((place) => place.locationId)).toEqual([MAIN])
    expect(log.entries.length).toBeGreaterThan(0)
    expect(log.entries.every((row) => row.personId === blair.id)).toBe(true)
    expect(log.entries.map((row) => row.locationId)).not.toContain(SIDE)

    const own: LogTodayResponse = await (await call('/api/log/today', { cookie: blair.cookie })).json()
    expect(own.entries.map((row) => row.locationId)).toContain(SIDE)
    await lock()
  })

  it('asks for a PIN before reading or writing a log, and again once the entry has run out', async () => {
    await lock()
    for (const response of [
      await call('/api/log/today', { cookie: device }),
      await entry(device, { value: 3 }),
      await stamp('POST', device),
      await stamp('DELETE', device),
    ]) {
      expect(response.status).toBe(403)
      expect(await errorCode(response)).toBe('pin_required')
    }

    await unlocked(device, casey.id, CASEY_PIN)
    await env.DB.prepare("UPDATE device SET acting_until = '2000-01-01T00:00:00.000Z'").run()
    for (const response of [await entry(device, { value: 3 }), await stamp('POST', device), await stamp('DELETE', device)]) {
      expect(await errorCode(response)).toBe('pin_required')
    }
    expect(await storedValue(casey.id)).toEqual({ value: 12, updatedBy: blair.id })
  })

  it('refuses a change made under one name that arrives after someone else entered their PIN', async () => {
    await unlocked(device, casey.id, CASEY_PIN)
    const late = await entry(device, { personId: blair.id, value: 99 }, { [ACTING_HEADER]: blair.id })
    expect(late.status).toBe(409)
    expect(await errorCode(late)).toBe('acting_changed')
    expect(await storedValue(blair.id)).toEqual({ value: 40, updatedBy: blair.id })

    expect((await entry(device, { value: 5 }, { [ACTING_HEADER]: casey.id })).status).toBe(200)
    expect(await storedValue(casey.id)).toEqual({ value: 5, updatedBy: casey.id })
    await lock()
  })

  it('keeps a PIN entry alive for a change and for typing, never for a read', async () => {
    await unlocked(device, casey.id, CASEY_PIN)
    const soon = new Date(Date.now() + 5_000).toISOString()
    await env.DB.prepare('UPDATE device SET acting_until = ?').bind(soon).run()

    expect((await call('/api/log/today', { cookie: device })).status).toBe(200)
    expect(await actingUntil()).toBe(soon)

    const typing = await call('/api/device/active', { method: 'POST', cookie: device, headers: { [ACTING_HEADER]: casey.id } })
    const { acting }: StillActingResponse = await typing.json()
    expect(acting?.personId).toBe(casey.id)
    expect(acting?.until).toBe(await actingUntil())
    expect((await actingUntil()) ?? '').not.toBe(soon)

    const someoneElse = await call('/api/device/active', { method: 'POST', cookie: device, headers: { [ACTING_HEADER]: blair.id } })
    expect(await errorCode(someoneElse)).toBe('acting_changed')

    await lock()
    const after: StillActingResponse = await (await call('/api/device/active', { method: 'POST', cookie: device })).json()
    expect(after.acting).toBeNull()
  })
})
