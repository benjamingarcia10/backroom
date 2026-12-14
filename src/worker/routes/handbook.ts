import { asc, eq, max } from 'drizzle-orm'
import type { HandbookContentsResponse, HandbookPageResponse } from '../../shared/api.ts'
import { handbookOrderSchema, handbookPageSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { audit } from '../audit.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { handbookPage, person } from '../db/schema.ts'
import { body } from '../validate.ts'

const anyone = allow({ role: 'staff', module: 'handbook', device: 'read' })
const manager = allow({ role: 'manager', module: 'handbook' })

const SEARCH_LIMIT = 50
const SNIPPET_RADIUS = 70
const gone = 'That page is no longer in the handbook.'

/** `%` and `_` in what a person typed are letters, not wildcards. */
function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`
}

/** Markdown marks read as noise in a search result, so the snippet is cut from the text with them removed. */
function plain(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
        .replace(/[*_`~|]+/g, '')
        .trim(),
    )
    .filter((line) => line && !/^[-:\s]+$/.test(line))
    // A heading or a list item has no full stop of its own, so one is added to keep lines apart.
    .map((line) => (/[.!?:;…]$/.test(line) ? line : `${line}.`))
    .join(' ')
    .replace(/\s+/g, ' ')
}

function snippet(markdown: string, query: string): string | null {
  const text = plain(markdown)
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return null
  const start = Math.max(0, text.lastIndexOf(' ', Math.max(0, at - SNIPPET_RADIUS)) + 1)
  const endSpace = text.indexOf(' ', at + query.length + SNIPPET_RADIUS)
  const end = endSpace < 0 ? text.length : endSpace
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

export const handbook = router()
  .get('/', anyone, async (c) => {
    const query = (c.req.query('q') ?? '').trim().slice(0, 100)
    if (!query) {
      const rows = await database(c.env)
        .select({ id: handbookPage.id, title: handbookPage.title, updatedAt: handbookPage.updatedAt })
        .from(handbookPage)
        .orderBy(asc(handbookPage.position), asc(handbookPage.createdAt))
      const response: HandbookContentsResponse = { pages: rows.map((row) => ({ ...row, snippet: null })) }
      return c.json(response)
    }

    const { results } = await c.env.DB.prepare(
      `SELECT id, title, body, updated_at, title LIKE ?1 ESCAPE '\\' AS in_title FROM handbook_page
       WHERE title LIKE ?1 ESCAPE '\\' OR body LIKE ?1 ESCAPE '\\'
       ORDER BY in_title DESC, position, created_at
       LIMIT ?2`,
    )
      .bind(likePattern(query), SEARCH_LIMIT)
      .all<{ id: string; title: string; body: string; updated_at: string; in_title: number }>()
    const response: HandbookContentsResponse = {
      pages: results.map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: row.updated_at,
        snippet: snippet(row.body, query),
      })),
    }
    return c.json(response)
  })

  .post('/', manager, body(handbookPageSchema), async (c) => {
    const { title, body: text } = c.req.valid('json')
    const db = database(c.env)
    const id = crypto.randomUUID()
    const last = await db.select({ position: max(handbookPage.position) }).from(handbookPage).get()
    const position = (last?.position ?? -1) + 1
    await db.batch([
      db.insert(handbookPage).values({ id, title, body: text, position, updatedByPersonId: c.var.viewer.personId }),
      audit(db, c.var.viewer, { action: 'handbook.page_created', entity: 'handbook_page', entityId: id, detail: { title } }),
    ])
    return c.json({ id }, 201)
  })

  // Declared before `/:id`, so "order" is never read as a page id.
  .put('/order', manager, body(handbookOrderSchema), async (c) => {
    const { ids } = c.req.valid('json')
    const db = database(c.env)
    const existing = await db.select({ id: handbookPage.id }).from(handbookPage)
    const known = new Set(existing.map((row) => row.id))
    const named = new Set(ids)
    if (named.size !== ids.length || named.size !== known.size || ids.some((id) => !known.has(id))) {
      return refuse(c, 409, 'stale_order', 'The handbook changed while you were sorting it. Reload the page and try again.')
    }
    const now = new Date().toISOString()
    const [first, ...rest] = ids.map((id, position) =>
      db.update(handbookPage).set({ position, updatedAt: now }).where(eq(handbookPage.id, id)),
    )
    const log = audit(db, c.var.viewer, { action: 'handbook.reordered', entity: 'handbook_page', detail: { ids } })
    await (first ? db.batch([first, ...rest, log]) : log)
    return c.json({ ok: true })
  })

  .get('/:id', anyone, async (c) => {
    const row = await database(c.env)
      .select({
        id: handbookPage.id,
        title: handbookPage.title,
        body: handbookPage.body,
        updatedAt: handbookPage.updatedAt,
        revision: handbookPage.revision,
        updatedBy: person.displayName,
      })
      .from(handbookPage)
      .leftJoin(person, eq(person.id, handbookPage.updatedByPersonId))
      .where(eq(handbookPage.id, c.req.param('id')))
      .get()
    if (!row) return refuse(c, 404, 'not_found', gone)
    const response: HandbookPageResponse = row
    return c.json(response)
  })

  .put('/:id', manager, body(handbookPageSchema), async (c) => {
    const id = c.req.param('id')
    const { title, body: text, expectedRevision } = c.req.valid('json')
    const db = database(c.env)
    const updatedAt = new Date().toISOString()
    // The check and the write are one statement, so two saves at once cannot both pass it.
    const changed = await c.env.DB.prepare(
      `UPDATE handbook_page SET title = ?1, body = ?2, updated_at = ?3, updated_by_person_id = ?4, revision = revision + 1
       WHERE id = ?5 AND (?6 IS NULL OR revision = ?6)
       RETURNING revision`,
    )
      .bind(title, text, updatedAt, c.var.viewer.personId, id, expectedRevision ?? null)
      .first<{ revision: number }>()
    if (!changed) {
      const exists = await db.select({ id: handbookPage.id }).from(handbookPage).where(eq(handbookPage.id, id)).get()
      if (!exists) return refuse(c, 404, 'not_found', gone)
      return refuse(
        c,
        409,
        'edited_elsewhere',
        'Someone else saved this page while you were editing. Copy your changes, reload the page and add them again.',
      )
    }
    await audit(db, c.var.viewer, { action: 'handbook.page_updated', entity: 'handbook_page', entityId: id, detail: { title } })
    return c.json({ id, revision: changed.revision })
  })

  .delete('/:id', manager, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const existing = await db.select({ title: handbookPage.title }).from(handbookPage).where(eq(handbookPage.id, id)).get()
    if (!existing) return refuse(c, 404, 'not_found', gone)
    await db.batch([
      db.delete(handbookPage).where(eq(handbookPage.id, id)),
      audit(db, c.var.viewer, {
        action: 'handbook.page_deleted',
        entity: 'handbook_page',
        entityId: id,
        detail: { title: existing.title },
      }),
    ])
    return c.json({ ok: true })
  })
