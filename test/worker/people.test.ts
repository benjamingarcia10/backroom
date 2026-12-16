import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PeopleResponse } from '../../src/shared/api.ts'
import { addLocations, enrol, personWithCookie, publishShift, setPin, today, unlocked } from './device-support.ts'
import { raceBeforeBatch } from './race-support.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness, signIn, useApp } from './support.ts'

let owner: string | undefined
let manager: string | undefined

const invite = (cookie: string | undefined, body: unknown) => call('/api/people', { method: 'POST', cookie, body })
const patch = (cookie: string | undefined, id: string, body: unknown) =>
  call(`/api/people/${id}`, { method: 'PATCH', cookie, body })
const remove = (cookie: string | undefined, id: string) => call(`/api/people/${id}`, { method: 'DELETE', cookie })
const list = async (): Promise<PeopleResponse['people']> =>
  ((await (await call('/api/people', { cookie: owner })).json()) as PeopleResponse).people

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  owner = await cookieFor('owner')
  manager = await cookieFor('manager')
})

describe('invites', () => {
  it('add a person in the invited state, with the email in lower case', async () => {
    const response = await invite(owner, { displayName: ' Teo Marsh ', email: 'Teo@Example.com', role: 'staff' })
    expect(response.status).toBe(201)
    expect(await list()).toContainEqual(
      expect.objectContaining({ email: 'teo@example.com', displayName: 'Teo Marsh', role: 'staff', state: 'invited' }),
    )
    expect(await auditActions()).toContain('person.invited')
  })

  it('refuse an email that is already on the team, with the message on the email field', async () => {
    const response = await invite(owner, { displayName: 'Teo Again', email: 'teo@example.com', role: 'staff' })
    expect(response.status).toBe(409)
    const body: { error: { code: string; fields: Record<string, string> } } = await response.json()
    expect(body.error.code).toBe('already_member')
    expect(body.error.fields.email).toMatch(/already on the team/)
  })

  it('refuse a malformed email and an empty name, one message each', async () => {
    const response = await invite(owner, { displayName: '', email: 'not-an-email', role: 'staff' })
    expect(response.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await response.json()
    expect(Object.keys(body.error.fields).toSorted()).toEqual(['displayName', 'email'])
  })

  it('bring a removed person back as invited', async () => {
    const id = await addPerson('back@example.com', 'manager', 'removed')
    const response = await invite(owner, { displayName: 'Back Again', email: 'back@example.com', role: 'staff' })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ id })
    expect(await list()).toContainEqual(expect.objectContaining({ id, role: 'staff', state: 'invited', displayName: 'Back Again' }))
  })
})

describe('a manager', () => {
  it('invites staff and nobody above staff', async () => {
    expect((await invite(manager, { displayName: 'New Staff', email: 'new-staff@example.com', role: 'staff' })).status).toBe(201)
    for (const role of ['manager', 'owner']) {
      const response = await invite(manager, { displayName: 'Too High', email: `too-high-${role}@example.com`, role })
      expect(response.status, role).toBe(403)
    }
  })

  it('cannot promote anyone, or change or remove a manager or an owner', async () => {
    const staffId = await addPerson('promote-me@example.com', 'staff')
    const otherManager = await addPerson('other-manager@example.com', 'manager')
    const ownerId = await addPerson('owner@example.com', 'owner')

    expect((await patch(manager, staffId, { role: 'manager' })).status).toBe(403)
    expect((await patch(manager, otherManager, { role: 'staff' })).status).toBe(403)
    expect((await remove(manager, otherManager)).status).toBe(403)
    expect((await remove(manager, ownerId)).status).toBe(403)
    expect((await patch(manager, staffId, { displayName: 'Renamed' })).status).toBe(200)
    expect((await remove(manager, staffId)).status).toBe(200)
  })
})

describe('role changes', () => {
  it('are made by an owner and recorded', async () => {
    const id = await addPerson('rise@example.com', 'staff')
    expect((await patch(owner, id, { role: 'manager' })).status).toBe(200)
    expect(await list()).toContainEqual(expect.objectContaining({ id, role: 'manager' }))
    expect(await auditActions()).toContain('person.role_changed')
  })

  it('are not undone by a name change that read the role before someone else changed it', async () => {
    const id = await addPerson('promoted-meanwhile@example.com', 'staff')
    raceBeforeBatch(/^update "?person"?/i, () => env.DB.prepare("UPDATE person SET role = 'manager' WHERE id = ?").bind(id).run())
    try {
      const renamed = await patch(owner, id, { displayName: 'Renamed Meanwhile' })
      expect(renamed.status).toBe(409)
      expect(await errorCode(renamed)).toBe('stale')
    } finally {
      useApp(null)
    }
    expect(await list()).toContainEqual(expect.objectContaining({ id, role: 'manager', displayName: 'promoted-meanwhile' }))
  })

  it('never leave the business without an owner', async () => {
    const ownerId = await addPerson('owner@example.com', 'owner')
    // An owner who has only been invited has not proved they can sign in, so they do not count.
    await addPerson('invited-owner@example.com', 'owner', 'invited')

    const demoted = await patch(owner, ownerId, { role: 'manager' })
    expect(demoted.status).toBe(409)
    expect(await errorCode(demoted)).toBe('last_owner')
    const removed = await remove(owner, ownerId)
    expect(removed.status).toBe(409)
    expect(await errorCode(removed)).toBe('last_owner')
    expect((await patch(owner, ownerId, { displayName: 'Still Owner' })).status).toBe(200)

    const second = await addPerson('second-owner@example.com', 'owner')
    expect((await patch(owner, second, { role: 'staff' })).status).toBe(200)
    expect((await list()).filter((row) => row.role === 'owner' && row.state === 'active')).toHaveLength(1)
  })
})

describe('removal', () => {
  it('ends every session of the person at once and takes them off the list', async () => {
    const id = await addPerson('leaving@example.com', 'staff')
    const phone = (await signIn('leaving@example.com')).cookie ?? ''
    const laptop = (await signIn('leaving@example.com')).cookie ?? ''
    expect((await call('/api/workplace', { cookie: phone })).status).toBe(200)

    expect((await remove(owner, id)).status).toBe(200)

    for (const cookie of [phone, laptop]) {
      expect((await call('/api/workplace', { cookie })).status).toBe(401)
    }
    const left = await env.DB.prepare('SELECT count(*) AS total FROM session WHERE person_id = ?').bind(id).first<{ total: number }>()
    expect(left?.total).toBe(0)
    expect((await list()).map((row) => row.id)).not.toContain(id)
    expect((await signIn('leaving@example.com')).cookie).toBeNull()
    expect(await auditActions()).toContain('person.removed')
    expect((await remove(owner, id)).status).toBe(404)
  })

  it('keeps the person and their sessions when ending the sessions fails, so it never stops halfway', async () => {
    const id = await addPerson('halfway@example.com', 'staff')
    const phone = (await signIn('halfway@example.com')).cookie ?? ''
    await env.DB.prepare("CREATE TRIGGER keep_sessions BEFORE DELETE ON session BEGIN SELECT RAISE(ABORT, 'sessions kept'); END").run()
    try {
      expect((await remove(owner, id)).status).toBe(500)
    } finally {
      await env.DB.prepare('DROP TRIGGER keep_sessions').run()
    }
    expect(await list()).toContainEqual(expect.objectContaining({ id, state: 'active' }))
    expect((await call('/api/workplace', { cookie: phone })).status).toBe(200)
  })

  it('forgets their PIN and ends their turn on a shared device, so inviting them again brings no old PIN back', async () => {
    await addLocations()
    const leaver = await personWithCookie('pin-leaver@example.com')
    expect((await setPin(leaver.cookie, '4826')).status).toBe(200)
    await publishShift(leaver.id, today())
    const tablet = (await enrol('manager@example.com')).cookie
    await unlocked(tablet, leaver.id, '4826')

    expect((await remove(owner, leaver.id)).status).toBe(200)

    const acting = await env.DB.prepare('SELECT count(*) AS total FROM device WHERE acting_person_id = ?').bind(leaver.id).first<{ total: number }>()
    expect(acting?.total).toBe(0)
    expect((await invite(owner, { displayName: 'Pin Leaver', email: 'pin-leaver@example.com', role: 'staff' })).status).toBe(201)
    const pin = await env.DB.prepare('SELECT pin_hash AS hash, pin_salt AS salt FROM person WHERE id = ?')
      .bind(leaver.id)
      .first<{ hash: string | null; salt: string | null }>()
    expect(pin).toEqual({ hash: null, salt: null })
  })

  it('brings no old PIN back when inviting again someone removed while their PIN was kept', async () => {
    const leaver = await personWithCookie('kept-pin@example.com')
    expect((await setPin(leaver.cookie, '4826')).status).toBe(200)
    await env.DB.prepare("UPDATE person SET state = 'removed' WHERE id = ?").bind(leaver.id).run()

    expect((await invite(owner, { displayName: 'Kept Pin', email: 'kept-pin@example.com', role: 'staff' })).status).toBe(201)
    const pin = await env.DB.prepare('SELECT pin_hash AS hash, pin_salt AS salt FROM person WHERE id = ?')
      .bind(leaver.id)
      .first<{ hash: string | null; salt: string | null }>()
    expect(pin).toEqual({ hash: null, salt: null })
  })

  it('leaves the last owner signed in when their removal is refused', async () => {
    const active = await env.DB.prepare("SELECT id FROM person WHERE role = 'owner' AND state = 'active'").all<{ id: string }>()
    expect(active.results).toEqual([{ id: 'per-owner@example.com' }])
    const refused = await remove(owner, 'per-owner@example.com')
    expect(refused.status).toBe(409)
    expect(await errorCode(refused)).toBe('last_owner')
    expect((await call('/api/workplace', { cookie: owner })).status).toBe(200)
  })
})

describe('staff', () => {
  it('cannot list, invite, change or remove anyone', async () => {
    const staff = await cookieFor('staff')
    expect((await call('/api/people', { cookie: staff })).status).toBe(403)
    expect((await invite(staff, { displayName: 'Friend', email: 'friend@example.com', role: 'staff' })).status).toBe(403)
    expect((await patch(staff, 'per-manager@example.com', { role: 'staff' })).status).toBe(403)
    expect((await remove(staff, 'per-manager@example.com')).status).toBe(403)
  })
})
