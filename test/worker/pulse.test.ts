import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { BootstrapResponse, PulseResponse } from '../../src/shared/api.ts'
import { MODULES } from '../../src/shared/modules.ts'
import { addDays, todayIn } from '../../src/shared/time.ts'
import { database } from '../../src/worker/db/client.ts'
import { unreadCountQuery } from '../../src/worker/pulse.ts'
import { addLocations, enrol, publishShift } from './device-support.ts'
import { addPerson, call, cookieFor, migrate, seedBusiness, signIn } from './support.ts'

let staff: string | undefined
let manager: string | undefined
let owner: string | undefined
const staffId = 'per-staff@example.com'
const otherId = 'per-other@example.com'
const managerId = 'per-manager@example.com'
const soon = () => addDays(todayIn('America/Chicago'), 7)

async function pulse(cookie: string | undefined): Promise<PulseResponse> {
  const response = await call('/api/pulse', { cookie })
  expect(response.status, await response.clone().text()).toBe(200)
  return response.json()
}

async function bootstrapVersion(cookie: string | undefined): Promise<string> {
  return ((await (await call('/api/bootstrap', { cookie })).json()) as BootstrapResponse).version
}

async function requestTimeOff(id: string, personId: string) {
  await env.DB.prepare("INSERT INTO time_off (id, person_id, first_day, last_day, state) VALUES (?, ?, ?, ?, 'requested')")
    .bind(id, personId, soon(), soon())
    .run()
}

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  await addLocations()
  staff = await cookieFor('staff')
  manager = await cookieFor('manager')
  owner = await cookieFor('owner')
  await addPerson('other@example.com', 'staff')
})

describe('the pulse', () => {
  it('answers each person with the bootstrap version they booted with', async () => {
    for (const cookie of [staff, manager, owner]) expect((await pulse(cookie)).version).toBe(await bootstrapVersion(cookie))
  })

  it('moves the version when the owner changes what navigation shows, and not otherwise', async () => {
    const before = (await pulse(staff)).version
    await env.DB.prepare("UPDATE person SET display_name = 'someone else' WHERE id = ?").bind(otherId).run()
    expect((await pulse(staff)).version).toBe(before)

    await seedBusiness(MODULES.filter((id) => id !== 'handbook'))
    const switched = (await pulse(staff)).version
    expect(switched).not.toBe(before)
    expect(switched).toBe(await bootstrapVersion(staff))

    await env.DB.prepare("UPDATE business SET name = 'Renamed Shop'").run()
    expect((await pulse(staff)).version).not.toBe(switched)
    await env.DB.prepare("UPDATE business SET name = 'Test Shop'").run()
    await seedBusiness()
  })

  it('moves the version when the person’s own role changes', async () => {
    const before = (await pulse(staff)).version
    await env.DB.prepare("UPDATE person SET role = 'manager' WHERE id = ?").bind(staffId).run()
    expect((await pulse(staff)).version).not.toBe(before)
    await env.DB.prepare("UPDATE person SET role = 'staff' WHERE id = ?").bind(staffId).run()
  })

  it('counts unread posts for each person', async () => {
    const posted = await call('/api/announcements', { method: 'POST', cookie: manager, body: { title: 'Hello', body: 'Read me.' } })
    expect(posted.status).toBe(201)
    const { id } = (await posted.json()) as { id: string }
    expect((await pulse(staff)).counts.announcements).toBe(1)
    expect((await pulse(manager)).counts.announcements).toBe(0)
    await call(`/api/announcements/${id}/ack`, { method: 'POST', cookie: staff })
    expect((await pulse(staff)).counts.announcements).toBe(0)
  })

  it('counts posts with no last day and posts ending today, and not posts that have ended', async () => {
    const today = todayIn('America/Chicago')
    await addPerson('reader@example.com', 'staff')
    const reader = (await signIn('reader@example.com')).cookie ?? undefined
    const before = (await pulse(reader)).counts.announcements ?? 0
    const post = env.DB.prepare("INSERT INTO announcement (id, title, body, expires_on) VALUES (?, 'Post', 'Body.', ?)")
    await env.DB.batch([post.bind('ann-open', null), post.bind('ann-today', today), post.bind('ann-ended', addDays(today, -1))])
    expect((await pulse(reader)).counts.announcements).toBe(before + 2)
  })

  it('counts unread posts by searching the expiry index, never by scanning every post', async () => {
    const { sql, params } = unreadCountQuery(database(env), staffId, todayIn('America/Chicago')).toSQL()
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ detail: string }>()
    const plan = results.map((row) => row.detail)
    expect(plan).toContain('SEARCH announcement USING INDEX announcement_expires_idx (expires_on=?)')
    expect(plan).toContain('SEARCH announcement USING INDEX announcement_expires_idx (expires_on>?)')
    expect(plan.filter((step) => step.startsWith('SCAN'))).toEqual([])
  })

  it('gives managers a reads mark that moves when anyone reads a post, and staff none', async () => {
    const posted = await call('/api/announcements', { method: 'POST', cookie: manager, body: { title: 'Second', body: 'Read me too.' } })
    const { id } = (await posted.json()) as { id: string }
    expect((await pulse(staff)).reads).toBeNull()
    const before = (await pulse(manager)).reads
    await call(`/api/announcements/${id}/ack`, { method: 'POST', cookie: (await signIn('other@example.com')).cookie ?? undefined })
    expect((await pulse(manager)).reads).not.toBe(before)
  })

  it('counts time off waiting for this person’s answer, for managers and owners only', async () => {
    await requestTimeOff('to-staff', staffId)
    await requestTimeOff('to-manager', managerId)
    expect((await pulse(staff)).counts.timeOff).toBeUndefined()
    // A manager answers staff, never themselves or another manager. An owner answers anyone.
    expect((await pulse(manager)).counts.timeOff).toBe(1)
    expect((await pulse(owner)).counts.timeOff).toBe(2)
  })

  it('counts trades the person can take, and trades waiting for a manager', async () => {
    await publishShift(otherId, soon())
    const shiftId = `shift-${otherId}-${soon()}-loc-main`
    await env.DB.prepare("INSERT INTO trade (id, shift_id, shift_version, from_person_id, state) VALUES ('trade-open', ?, 1, ?, 'offered')")
      .bind(shiftId, otherId)
      .run()
    expect((await pulse(staff)).counts.trades).toBe(1)
  })

  it('tells the owner when calendar sync needs them, and nobody else', async () => {
    expect((await pulse(owner)).counts.calendar).toBe(0)
    await env.DB.prepare("INSERT INTO calendar_account (id, email, refresh_token, state) VALUES (1, 'shop@example.com', 'sealed', 'connected')").run()
    expect((await pulse(owner)).counts.calendar).toBe(0)
    await env.DB.prepare("INSERT INTO sync_outbox (kind, subject_id, attempts, failed_at, last_error) VALUES ('person', ?, 10, '2031-01-01T00:00:00Z', 'refused')")
      .bind(staffId)
      .run()
    expect((await pulse(owner)).counts.calendar).toBe(1)
    await env.DB.prepare('DELETE FROM sync_outbox').run()
    await env.DB.prepare("UPDATE calendar_account SET state = 'reconnect'").run()
    expect((await pulse(owner)).counts.calendar).toBe(1)
    expect((await pulse(manager)).counts.calendar).toBeUndefined()
    await env.DB.prepare('DELETE FROM calendar_account').run()
  })

  it('leaves out the count of a switched-off module', async () => {
    await seedBusiness(['schedule'])
    try {
      expect((await pulse(owner)).counts).toEqual({})
    } finally {
      await seedBusiness()
    }
  })

  it('answers a shared device with the version only, since no count there is one person’s', async () => {
    await publishShift(managerId, todayIn('America/Chicago'))
    const device = await enrol('manager@example.com')
    const answer = await pulse(device.cookie)
    expect(answer.counts).toEqual({})
    expect(answer.reads).toBeNull()
    expect(answer.version).toBe(await bootstrapVersion(device.cookie))
  })

  it('is refused signed out', async () => {
    expect((await call('/api/pulse')).status).toBe(401)
  })
})
