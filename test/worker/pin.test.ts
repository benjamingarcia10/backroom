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

/** Moves a lockout's end into the past, as if its fifteen minutes had gone by. */
async function endLockouts() {
  await env.DB.batch([
    env.DB.prepare("UPDATE person SET pin_locked_until = '2000-01-01T00:00:00.000Z' WHERE pin_locked_until IS NOT NULL"),
    env.DB.prepare("UPDATE device SET pin_locked_until = '2000-01-01T00:00:00.000Z' WHERE pin_locked_until IS NOT NULL"),
  ])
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

  it('refuses a PIN someone else already uses, without saying whose it is', async () => {
    const response = await setPin(devon.cookie, CASEY_PIN)
    expect(response.status).toBe(409)
    expect(await errorCode(response)).toBe('pin_taken')
    const text = JSON.stringify(await response.json())
    expect(text).not.toMatch(/casey/i)

    expect((await setPin(devon.cookie, DEVON_PIN)).status).toBe(200)
    // Casey's own PIN still names Casey.
    await unlocked(device, casey.id, CASEY_PIN)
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

  it('stops taking PINs on a device after ten wrong ones in a row, for anyone', async () => {
    for (let attempt = 1; attempt <= 10; attempt++) await unlock(device, 'per-nobody', '9999')
    const response = await unlock(device, casey.id, CASEY_PIN)
    expect(response.status).toBe(429)
    expect(await errorCode(response)).toBe('device_locked')
    await endLockouts()
    await unlocked(device, casey.id, CASEY_PIN)
  })

  it('does not take a PIN for a person who is not on shift here', async () => {
    const away = await personWithCookie('emery@example.com')
    expect((await setPin(away.cookie, '6093')).status).toBe(200)
    const response = await unlock(device, away.id, '6093')
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('pin_wrong')
  })
})
