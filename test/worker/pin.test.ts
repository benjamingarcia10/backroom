import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PinStatusResponse } from '../../src/shared/api.ts'
import { addPerson, call, errorCode, migrate, seedBusiness } from './support.ts'
import { addLocations, enrol, personWithCookie, publishShift, setPin, today, unlock, unlocked } from './device-support.ts'

let casey = { id: '', cookie: '' }
let devon = { id: '', cookie: '' }
let device = ''

const CASEY_PIN = '4826'
const DEVON_PIN = '7351'

async function lockState(personId: string) {
  return env.DB.prepare('SELECT pin_failures AS failures, pin_locked_until AS lockedUntil FROM person WHERE id = ?')
    .bind(personId)
    .first<{ failures: number; lockedUntil: string | null }>()
}

/** Moves lockouts and the device's counting window into the past, as if fifteen minutes had gone by. */
async function endLockouts() {
  await env.DB.batch([
    env.DB.prepare("UPDATE person SET pin_locked_until = '2000-01-01T00:00:00.000Z' WHERE pin_locked_until IS NOT NULL"),
    env.DB.prepare("UPDATE device SET pin_locked_until = '2000-01-01T00:00:00.000Z' WHERE pin_locked_until IS NOT NULL"),
    env.DB.prepare("UPDATE device SET pin_window_ends = '2000-01-01T00:00:00.000Z' WHERE pin_window_ends IS NOT NULL"),
  ])
}

async function wrongTries(count: number) {
  const codes: string[] = []
  for (let attempt = 1; attempt <= count; attempt++) codes.push((await errorCode(await unlock(device, 'per-nobody', '9999'))) ?? '')
  return codes
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  await addLocations()
  await addPerson('manager@example.com', 'manager')
  casey = await personWithCookie('casey@example.com')
  devon = await personWithCookie('devon@example.com')
  await publishShift(casey.id, today())
  await publishShift(devon.id, today())
  device = (await enrol('manager@example.com')).cookie
})

describe('setting a PIN', () => {
  it('is done from the person’s own session and stores no PIN in clear', async () => {
    const before: PinStatusResponse = await (await call('/api/pin', { cookie: casey.cookie })).json()
    expect(before.set).toBe(false)

    const response = await setPin(casey.cookie, CASEY_PIN)
    expect(response.status).toBe(200)
    const after: PinStatusResponse = await (await call('/api/pin', { cookie: casey.cookie })).json()
    expect(after.set).toBe(true)

    const row = await env.DB.prepare('SELECT pin_hash AS hash, pin_salt AS salt FROM person WHERE id = ?')
      .bind(casey.id)
      .first<{ hash: string; salt: string }>()
    expect(row?.hash).toBeTruthy()
    expect(row?.salt).toBeTruthy()
    expect(row?.hash).not.toContain(CASEY_PIN)
    const actions = await env.DB.prepare("SELECT detail FROM audit_event WHERE action = 'person.pin_set'").all<{ detail: string | null }>()
    expect(actions.results.length).toBe(1)
    expect(JSON.stringify(actions.results)).not.toContain(CASEY_PIN)
  })

  it('refuses a PIN that is not 4 to 8 digits, or is too easy to guess', async () => {
    for (const pin of ['123', '123456789', '12a4', '1111', '1234', '9876', '000000']) {
      const response = await setPin(devon.cookie, pin)
      expect(response.status, pin).toBe(400)
      const body = (await response.json()) as { error: { fields: Record<string, string> } }
      expect(Object.keys(body.error.fields), pin).toEqual(['pin'])
    }
  })

  it('takes a PIN a coworker already uses exactly as any other, so setting one says nothing about anyone else’s', async () => {
    const fresh = await setPin(devon.cookie, '3816')
    const shared = await setPin(devon.cookie, CASEY_PIN)
    expect(shared.status).toBe(fresh.status)
    expect(await shared.text()).toBe(await fresh.text())

    // Each name still takes only its own person's PIN.
    await unlocked(device, casey.id, CASEY_PIN)
    await unlocked(device, devon.id, CASEY_PIN)
    expect((await setPin(devon.cookie, DEVON_PIN)).status).toBe(200)
  })

  it('records each PIN set under its person, and allows five an hour', async () => {
    const quinn = await personWithCookie('quinn@example.com')
    const pins = ['2719', '3820', '4931', '5042', '6153']
    for (const pin of pins) expect((await setPin(quinn.cookie, pin)).status, pin).toBe(200)

    const sixth = await setPin(quinn.cookie, '7264')
    expect(sixth.status).toBe(429)
    expect(await errorCode(sixth)).toBe('pin_changes')
    // The refused PIN was not stored: the last one set still works.
    await publishShift(quinn.id, today())
    await unlocked(device, quinn.id, '6153')

    const logged = await env.DB.prepare(
      "SELECT actor_person_id AS actor, at, detail FROM audit_event WHERE action = 'person.pin_set' AND entity_id = ?",
    )
      .bind(quinn.id)
      .all<{ actor: string; at: string; detail: string | null }>()
    expect(logged.results).toHaveLength(5)
    expect(logged.results.every((row) => row.actor === quinn.id && row.at)).toBe(true)
    for (const pin of [...pins, '7264']) expect(JSON.stringify(logged.results)).not.toContain(pin)

    // Someone else's changes are their own.
    expect((await setPin(casey.cookie, CASEY_PIN)).status).toBe(200)

    // An hour on, the next change is taken.
    await env.DB.prepare("UPDATE audit_event SET at = '2000-01-01T00:00:00.000Z' WHERE action = 'person.pin_set' AND entity_id = ?").bind(quinn.id).run()
    expect((await setPin(quinn.cookie, '7264')).status).toBe(200)
  })

  it('lets a person set the same PIN again, and clear it', async () => {
    expect((await setPin(devon.cookie, DEVON_PIN)).status).toBe(200)
    const cleared = await call('/api/pin', { method: 'DELETE', cookie: devon.cookie })
    expect(((await cleared.json()) as PinStatusResponse).set).toBe(false)
    expect((await unlock(device, devon.id, DEVON_PIN)).status).toBe(403)
    expect((await setPin(devon.cookie, DEVON_PIN)).status).toBe(200)
  })

  it('is refused on a shared device, whoever has entered a PIN there', async () => {
    await unlocked(device, casey.id, CASEY_PIN)
    const response = await call('/api/pin', { method: 'PUT', cookie: device, body: { pin: '5048' } })
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('device_forbidden')
  })
})

describe('checking a PIN on a device', () => {
  it('refuses a wrong PIN and says how many tries are left', async () => {
    const response = await unlock(device, devon.id, '9999')
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('pin_wrong')
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain('4 tries left')
    // A right PIN starts the count again.
    await unlocked(device, devon.id, DEVON_PIN)
    expect((await lockState(devon.id))?.failures).toBe(0)
  })

  it('locks the name after five wrong PINs, so the right one is refused until the lockout ends', async () => {
    const answers: string[] = []
    for (let attempt = 1; attempt <= 5; attempt++) answers.push((await errorCode(await unlock(device, devon.id, '9999'))) ?? '')
    expect(answers).toEqual(['pin_wrong', 'pin_wrong', 'pin_wrong', 'pin_wrong', 'pin_locked'])

    const sixth = await unlock(device, devon.id, DEVON_PIN)
    expect(sixth.status).toBe(429)
    expect(await errorCode(sixth)).toBe('pin_locked')

    const logged = await env.DB.prepare("SELECT entity_id AS person, device_id AS device FROM audit_event WHERE action = 'person.pin_locked'").first<{
      person: string
      device: string | null
    }>()
    expect(logged?.person).toBe(devon.id)
    expect(logged?.device).toBeTruthy()

    // Another person on the same device is not held up.
    await unlocked(device, casey.id, CASEY_PIN)
  })

  it('takes the right PIN again once the lockout has ended, with a fresh count', async () => {
    await endLockouts()
    await unlocked(device, devon.id, DEVON_PIN)
    const wrong = await unlock(device, devon.id, '9999')
    expect(((await wrong.json()) as { error: { message: string } }).error.message).toContain('4 tries left')
    await unlocked(device, devon.id, DEVON_PIN)
  })

  it('counts tries sent all at once, so they cannot get past the limit', async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, () => unlock(device, devon.id, '9999')))
    const statuses = answers.map((response) => response.status)
    expect(statuses.filter((status) => status === 403).length).toBeLessThanOrEqual(4)
    expect((await unlock(device, devon.id, DEVON_PIN)).status).toBe(429)
    await endLockouts()
    await unlocked(device, devon.id, DEVON_PIN)
  })

  it('stops taking PINs on a device after ten wrong ones within fifteen minutes, for anyone', async () => {
    const lockouts = async () =>
      (await env.DB.prepare("SELECT count(*) AS n FROM audit_event WHERE action = 'device.pin_locked'").first<{ n: number }>())?.n ?? 0
    await endLockouts()
    const before = await lockouts()
    expect(await wrongTries(10)).toEqual([...Array(9).fill('pin_wrong'), 'device_locked'])
    const response = await unlock(device, casey.id, CASEY_PIN)
    expect(response.status).toBe(429)
    expect(await errorCode(response)).toBe('device_locked')
    expect(await lockouts()).toBe(before + 1)
    await endLockouts()
    await unlocked(device, casey.id, CASEY_PIN)
  })

  it('keeps counting wrong PINs on a device when someone enters their own right one in between', async () => {
    await endLockouts()
    await wrongTries(5)
    await unlocked(device, casey.id, CASEY_PIN)
    await wrongTries(4)
    await unlocked(device, devon.id, DEVON_PIN)
    expect(await wrongTries(1)).toEqual(['device_locked'])
    expect(await errorCode(await unlock(device, casey.id, CASEY_PIN))).toBe('device_locked')
  })

  it('forgets a device’s wrong PINs once fifteen minutes have passed', async () => {
    await endLockouts()
    expect(await wrongTries(9)).toEqual(Array(9).fill('pin_wrong'))
    await endLockouts()
    expect(await wrongTries(9)).toEqual(Array(9).fill('pin_wrong'))
    await unlocked(device, casey.id, CASEY_PIN)
  })

  it('records a right PIN under its person and the device, without the PIN', async () => {
    await endLockouts()
    await unlocked(device, devon.id, DEVON_PIN)
    const logged = await env.DB.prepare(
      "SELECT actor_person_id AS actor, device_id AS device, detail FROM audit_event WHERE action = 'device.unlocked' ORDER BY id DESC",
    ).first<{ actor: string; device: string | null; detail: string | null }>()
    expect(logged?.actor).toBe(devon.id)
    expect(logged?.device).toBeTruthy()
    expect(String(logged?.detail)).not.toContain(DEVON_PIN)
  })

  it('does not take a PIN for a person who is not on shift here', async () => {
    const away = await personWithCookie('emery@example.com')
    expect((await setPin(away.cookie, '6093')).status).toBe(200)
    const response = await unlock(device, away.id, '6093')
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('pin_wrong')
  })
})

describe('changing your own PIN', () => {
  const actingOn = async (personId: string) =>
    (await env.DB.prepare('SELECT count(*) AS total FROM device WHERE acting_person_id = ?').bind(personId).first<{ total: number }>())?.total

  it('ends your turn on a shared device when you set, change or clear it', async () => {
    await endLockouts()
    const fern = await personWithCookie('fern@example.com')
    await publishShift(fern.id, today())
    expect((await setPin(fern.cookie, '5170')).status).toBe(200)

    await unlocked(device, fern.id, '5170')
    expect(await actingOn(fern.id)).toBe(1)
    expect((await setPin(fern.cookie, '6281')).status).toBe(200)
    expect(await actingOn(fern.id)).toBe(0)

    await unlocked(device, fern.id, '6281')
    expect((await call('/api/pin', { method: 'DELETE', cookie: fern.cookie })).status).toBe(200)
    expect(await actingOn(fern.id)).toBe(0)
  })
})
