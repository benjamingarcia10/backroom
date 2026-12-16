import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type {
  AnnouncementsResponse,
  AnnouncementSummary,
  ReadersResponse,
  UnreadAnnouncementsResponse,
} from '../../src/shared/api.ts'
import { addDays, todayIn } from '../../src/shared/time.ts'
import { feedQuery, UNREAD } from '../../src/worker/routes/announcements.ts'
import { addPerson, auditActions, call, cookieFor, errorCode, migrate, seedBusiness, signIn } from './support.ts'

let manager: string | undefined
let staff: string | undefined
let otherStaff: string | undefined

const today = () => todayIn('America/Chicago')

async function post(body: Record<string, unknown>, cookie = manager): Promise<string> {
  const response = await call('/api/announcements', { method: 'POST', cookie, body: { body: 'Details inside.', ...body } })
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { id: string }).id
}

async function feed(cookie: string | undefined): Promise<AnnouncementsResponse> {
  const response = await call('/api/announcements', { cookie })
  expect(response.status).toBe(200)
  return response.json()
}

async function unread(cookie: string | undefined): Promise<UnreadAnnouncementsResponse> {
  return (await call('/api/announcements/unread', { cookie })).json()
}

const ack = (id: string, cookie: string | undefined) => call(`/api/announcements/${id}/ack`, { method: 'POST', cookie })

const find = (list: AnnouncementSummary[], id: string) => list.find((item) => item.id === id)

beforeAll(async () => {
  await migrate()
  await seedBusiness()
  manager = await cookieFor('manager')
  staff = await cookieFor('staff')
  await addPerson('second-staff@example.com', 'staff')
  otherStaff = (await signIn('second-staff@example.com')).cookie ?? undefined
})

describe('posting', () => {
  it('is for managers, and staff are refused with 403', async () => {
    const response = await call('/api/announcements', { method: 'POST', cookie: staff, body: { title: 'Hi', body: 'x' } })
    expect(response.status).toBe(403)
    expect(await errorCode(response)).toBe('forbidden')
  })

  it('needs a title and a message, with one message per field', async () => {
    const response = await call('/api/announcements', { method: 'POST', cookie: manager, body: { title: ' ', body: '' } })
    expect(response.status).toBe(400)
    const body: { error: { fields: Record<string, string> } } = await response.json()
    expect(Object.keys(body.error.fields).toSorted()).toEqual(['body', 'title'])
  })

  it('records who posted it and counts the author as a reader', async () => {
    const id = await post({ title: 'New till procedure' })
    const mine = find((await feed(manager)).current, id)
    expect(mine).toMatchObject({ title: 'New till procedure', read: true, author: 'manager', pinned: false, expiresOn: null })
    expect(mine?.readers?.read).toBe(1)
    expect(await auditActions()).toContain('announcement.posted')
  })

  it('puts pinned posts first for everyone, newest first within each group', async () => {
    const older = await post({ title: 'Pinned older', pinned: true })
    const plain = await post({ title: 'Plain newest' })
    const pinned = await post({ title: 'Pinned newer', pinned: true })
    for (const cookie of [manager, staff]) {
      const ids = (await feed(cookie)).current.map((item) => item.id)
      expect(ids.indexOf(pinned)).toBeLessThan(ids.indexOf(older))
      expect(ids.indexOf(older)).toBeLessThan(ids.indexOf(plain))
      expect(ids.slice(0, 2)).toEqual([pinned, older])
    }
  })
})

describe('expiry', () => {
  it('hides a post from staff after its last day, and managers see it under past posts', async () => {
    const id = await post({ title: 'Expired yesterday', expiresOn: addDays(today(), -1) })
    const staffFeed = await feed(staff)
    expect(find(staffFeed.current, id)).toBeUndefined()
    expect(staffFeed.past).toEqual([])
    expect((await unread(staff)).posts.map((item) => item.id)).not.toContain(id)

    const managerFeed = await feed(manager)
    expect(find(managerFeed.current, id)).toBeUndefined()
    expect(find(managerFeed.past, id)?.title).toBe('Expired yesterday')
  })

  it('still shows a post on its last day', async () => {
    const id = await post({ title: 'Last day today', expiresOn: today() })
    expect(find((await feed(staff)).current, id)).toBeDefined()
    expect((await unread(staff)).posts.map((item) => item.id)).toContain(id)
  })

  it('cannot be acknowledged once it has expired', async () => {
    const id = await post({ title: 'Too late', expiresOn: addDays(today(), -3) })
    expect((await ack(id, staff)).status).toBe(404)
  })
})

describe('past posts', () => {
  it('keep the newest when there are more than the list shows, whatever was pinned', async () => {
    const ended = addDays(today(), -10)
    const insert = (id: string, title: string, pinned: number, createdAt: string) =>
      env.DB.prepare('INSERT INTO announcement (id, title, body, pinned, expires_on, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, title, 'Old news.', pinned, ended, createdAt)
        .run()
    await insert('past-pinned-oldest', 'Oldest, once pinned', 1, '2020-01-01T00:00:00.000Z')
    for (let index = 0; index < 55; index++) {
      await insert(`past-${index}`, `Past ${index}`, 0, `2021-01-01T00:00:${String(index).padStart(2, '0')}.000Z`)
    }

    const past = (await feed(manager)).past
    expect(past).toHaveLength(50)
    expect(past.map((item) => item.id)).not.toContain('past-pinned-oldest')
    expect(past.map((item) => item.id)).toContain('past-54')
    const times = past.map((item) => item.postedAt)
    expect(times).toEqual(times.toSorted().toReversed())
  })
})

describe('acknowledgement', () => {
  it('clears the post from the unread count for that person only', async () => {
    const id = await post({ title: 'Read me' })
    const before = await unread(staff)
    expect(before.posts.map((item) => item.id)).toContain(id)

    expect((await ack(id, staff)).status).toBe(200)

    const after = await unread(staff)
    expect(after.count).toBe(before.count - 1)
    expect(after.posts.map((item) => item.id)).not.toContain(id)
    expect(find((await feed(staff)).current, id)?.read).toBe(true)
    expect((await unread(otherStaff)).posts.map((item) => item.id)).toContain(id)
  })

  it('is recorded once per person however often they press it', async () => {
    const id = await post({ title: 'Press twice' })
    await Promise.all([ack(id, staff), ack(id, staff), ack(id, staff)])
    expect((await ack(id, staff)).status).toBe(200)

    const rows = await env.DB.prepare('SELECT count(*) AS total FROM announcement_ack WHERE announcement_id = ? AND person_id = ?')
      .bind(id, 'per-staff@example.com')
      .first<{ total: number }>()
    expect(rows?.total).toBe(1)
    expect(find((await feed(manager)).current, id)?.readers?.read).toBe(2)
  })

  it('answers 404 for a post that does not exist', async () => {
    expect((await ack('no-such-post', staff)).status).toBe(404)
  })
})

describe('readers', () => {
  it('lists who has read a post and who has not, active people only', async () => {
    await addPerson('invited-only@example.com', 'staff', 'invited')
    const id = await post({ title: 'Who read this' })
    await ack(id, staff)

    const response = await call(`/api/announcements/${id}/readers`, { cookie: manager })
    expect(response.status).toBe(200)
    const readers: ReadersResponse = await response.json()
    const read = readers.read.map((person) => person.personId)
    const notRead = readers.unread.map((person) => person.personId)
    expect(read).toEqual(expect.arrayContaining(['per-manager@example.com', 'per-staff@example.com']))
    expect(notRead).toContain('per-second-staff@example.com')
    expect([...read, ...notRead]).not.toContain('per-invited-only@example.com')

    const summary = find((await feed(manager)).current, id)
    expect(summary?.readers).toEqual({ read: read.length, of: read.length + notRead.length })
  })

  it('are hidden from staff', async () => {
    const id = await post({ title: 'Private counts' })
    expect(find((await feed(staff)).current, id)?.readers).toBeNull()
    expect((await call(`/api/announcements/${id}/readers`, { cookie: staff })).status).toBe(403)
  })
})

describe('changes', () => {
  it('let a manager pin, edit and delete a post', async () => {
    const id = await post({ title: 'Draft wording' })
    const patched = await call(`/api/announcements/${id}`, { method: 'PATCH', cookie: manager, body: { pinned: true, title: 'Final wording' } })
    expect(patched.status).toBe(200)
    expect(find((await feed(staff)).current, id)).toMatchObject({ pinned: true, title: 'Final wording' })

    expect((await call(`/api/announcements/${id}`, { method: 'DELETE', cookie: manager })).status).toBe(200)
    expect(find((await feed(manager)).current, id)).toBeUndefined()
    expect(await auditActions()).toEqual(expect.arrayContaining(['announcement.updated', 'announcement.deleted']))
  })

  it('are refused to staff', async () => {
    const id = await post({ title: 'Hands off' })
    expect((await call(`/api/announcements/${id}`, { method: 'PATCH', cookie: staff, body: { pinned: true } })).status).toBe(403)
    expect((await call(`/api/announcements/${id}`, { method: 'DELETE', cookie: staff })).status).toBe(403)
  })
})

describe('reading live posts', () => {
  async function plan(sql: string, ...params: unknown[]): Promise<string[]> {
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ detail: string }>()
    return results.map((row) => row.detail)
  }

  it.each([
    ['the staff feed', feedQuery(true), ['viewer', today()]],
    ['the unread list', UNREAD, [today(), 'viewer']],
  ])('%s searches the expiry index instead of reading every post', async (_, sql, params) => {
    const steps = await plan(sql, ...params)
    expect(steps).toContain('SEARCH a USING INDEX announcement_expires_idx (expires_on=?)')
    expect(steps).toContain('SEARCH a USING INDEX announcement_expires_idx (expires_on>?)')
    expect(steps.filter((step) => step.startsWith('SCAN a'))).toEqual([])
  })
})
