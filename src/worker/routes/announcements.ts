import { and, asc, eq, sql } from 'drizzle-orm'
import type {
  AnnouncementsResponse,
  AnnouncementSummary,
  ReadersResponse,
  UnreadAnnouncementsResponse,
} from '../../shared/api.ts'
import { announcementIsLive, roleAtLeast } from '../../shared/domain.ts'
import { announcementSchema, announcementUpdateSchema } from '../../shared/schemas.ts'
import { todayIn } from '../../shared/time.ts'
import { refuse, router } from '../app.ts'
import { audit } from '../audit.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { announcement, announcementAck, person } from '../db/schema.ts'
import { body } from '../validate.ts'

const anyone = allow({ role: 'staff', module: 'announcements' })
const manager = allow({ role: 'manager', module: 'announcements' })

const UNREAD_SHOWN = 5
const PAST_SHOWN = 50
const gone = 'That post is no longer up.'

interface FeedRow {
  id: string
  title: string
  body: string
  pinned: number
  expires_on: string | null
  created_at: string
  author: string | null
  read: number
  read_count: number
}

/**
 * The posts the viewer may see, with their own read state and, for a manager,
 * how many active people have read it. One query, so the feed costs one round trip.
 * Managers see every post, past ones included. Staff see live posts only, found
 * through `announcement_expires_idx`; the `+` keeps SQLite from walking the
 * feed index for its order instead, which would read every post.
 */
export function feedQuery(live: boolean) {
  return `
  SELECT a.id, a.title, a.body, a.pinned, a.expires_on, a.created_at, p.display_name AS author,
    EXISTS (SELECT 1 FROM announcement_ack k WHERE k.announcement_id = a.id AND k.person_id = ?1) AS read,
    (SELECT count(*) FROM announcement_ack k JOIN person r ON r.id = k.person_id AND r.state = 'active'
      WHERE k.announcement_id = a.id) AS read_count
  FROM announcement a LEFT JOIN person p ON p.id = a.author_person_id
  ${live ? 'WHERE a.expires_on IS NULL OR a.expires_on >= ?2 ORDER BY +a.pinned DESC' : 'ORDER BY a.pinned DESC'}, a.created_at DESC`
}

/** Live posts the person has not read, through `announcement_expires_idx` as in `feedQuery`. */
export const UNREAD = `SELECT a.id, a.title, a.pinned, a.created_at FROM announcement a
       WHERE (a.expires_on IS NULL OR a.expires_on >= ?1)
         AND NOT EXISTS (SELECT 1 FROM announcement_ack k WHERE k.announcement_id = a.id AND k.person_id = ?2)
       ORDER BY +a.pinned DESC, a.created_at DESC`

export const announcements = router()
  .get('/', anyone, async (c) => {
    const viewer = c.var.viewer
    const isManager = roleAtLeast(viewer.role, 'manager')
    const today = todayIn(c.var.business.timeZone)
    const [feed, audience] = await c.env.DB.batch<FeedRow | { total: number }>([
      isManager ? c.env.DB.prepare(feedQuery(false)).bind(viewer.personId) : c.env.DB.prepare(feedQuery(true)).bind(viewer.personId, today),
      c.env.DB.prepare("SELECT count(*) AS total FROM person WHERE state = 'active'"),
    ])
    const everyone = (audience?.results[0] as { total: number } | undefined)?.total ?? 0

    const summary = (row: FeedRow): AnnouncementSummary => ({
      id: row.id,
      title: row.title,
      body: row.body,
      pinned: row.pinned === 1,
      expiresOn: row.expires_on,
      postedAt: row.created_at,
      author: row.author,
      read: row.read === 1,
      readers: isManager ? { read: row.read_count, of: everyone } : null,
    })

    const rows = (feed?.results ?? []) as FeedRow[]
    // A past post's pin no longer matters, so past posts are ordered newest first before the list is cut.
    const past = rows
      .filter((row) => !announcementIsLive(row.expires_on, today))
      .toSorted((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, PAST_SHOWN)
    const response: AnnouncementsResponse = {
      current: rows.filter((row) => announcementIsLive(row.expires_on, today)).map(summary),
      past: past.map(summary),
    }
    return c.json(response)
  })

  .get('/unread', anyone, async (c) => {
    const { results } = await c.env.DB.prepare(UNREAD)
      .bind(todayIn(c.var.business.timeZone), c.var.viewer.personId)
      .all<{ id: string; title: string; pinned: number; created_at: string }>()
    const response: UnreadAnnouncementsResponse = {
      count: results.length,
      posts: results.slice(0, UNREAD_SHOWN).map((row) => ({
        id: row.id,
        title: row.title,
        pinned: row.pinned === 1,
        postedAt: row.created_at,
      })),
    }
    return c.json(response)
  })

  .post('/', manager, body(announcementSchema), async (c) => {
    const input = c.req.valid('json')
    const viewer = c.var.viewer
    const db = database(c.env)
    const id = crypto.randomUUID()
    await db.batch([
      db.insert(announcement).values({ id, ...input, authorPersonId: viewer.personId }),
      // Whoever wrote it has read it, so the author never counts as unread.
      db.insert(announcementAck).values({ announcementId: id, personId: viewer.personId }),
      audit(db, viewer, {
        action: 'announcement.posted',
        entity: 'announcement',
        entityId: id,
        detail: { title: input.title, pinned: input.pinned, expiresOn: input.expiresOn },
      }),
    ])
    return c.json({ id }, 201)
  })

  .patch('/:id', manager, body(announcementUpdateSchema), async (c) => {
    const id = c.req.param('id')
    const input = c.req.valid('json')
    const db = database(c.env)
    const existing = await db.select({ id: announcement.id }).from(announcement).where(eq(announcement.id, id)).get()
    if (!existing) return refuse(c, 404, 'not_found', gone)
    await db.batch([
      db
        .update(announcement)
        .set({ ...input, updatedAt: new Date().toISOString() })
        .where(eq(announcement.id, id)),
      audit(db, c.var.viewer, { action: 'announcement.updated', entity: 'announcement', entityId: id, detail: input }),
    ])
    return c.json({ id })
  })

  .delete('/:id', manager, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const existing = await db.select({ title: announcement.title }).from(announcement).where(eq(announcement.id, id)).get()
    if (!existing) return refuse(c, 404, 'not_found', gone)
    await db.batch([
      db.delete(announcement).where(eq(announcement.id, id)),
      audit(db, c.var.viewer, {
        action: 'announcement.deleted',
        entity: 'announcement',
        entityId: id,
        detail: { title: existing.title },
      }),
    ])
    return c.json({ ok: true })
  })

  .post('/:id/ack', anyone, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const post = await db.select({ expiresOn: announcement.expiresOn }).from(announcement).where(eq(announcement.id, id)).get()
    if (!post || !announcementIsLive(post.expiresOn, todayIn(c.var.business.timeZone))) {
      return refuse(c, 404, 'not_found', gone)
    }
    await db.insert(announcementAck).values({ announcementId: id, personId: c.var.viewer.personId }).onConflictDoNothing()
    return c.json({ ok: true })
  })

  .get('/:id/readers', manager, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const post = await db.select({ id: announcement.id }).from(announcement).where(eq(announcement.id, id)).get()
    if (!post) return refuse(c, 404, 'not_found', gone)
    const rows = await db
      .select({ personId: person.id, displayName: person.displayName, at: announcementAck.at })
      .from(person)
      .leftJoin(announcementAck, and(eq(announcementAck.personId, person.id), eq(announcementAck.announcementId, id)))
      .where(eq(person.state, 'active'))
      .orderBy(asc(sql`${person.displayName} COLLATE NOCASE`))
    const response: ReadersResponse = { read: [], unread: [] }
    for (const row of rows) {
      if (row.at) response.read.push({ personId: row.personId, displayName: row.displayName, at: row.at })
      else response.unread.push({ personId: row.personId, displayName: row.displayName })
    }
    return c.json(response)
  })
