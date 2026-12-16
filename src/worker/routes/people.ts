import { and, asc, eq, ne, sql } from 'drizzle-orm'
import type { PeopleResponse, PersonSummary } from '../../shared/api.ts'
import { canManage } from '../../shared/domain.ts'
import { inviteSchema, personUpdateSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { audit, auditIfChanged } from '../audit.ts'
import { allow } from '../auth/guard.ts'
import { queuePersonIfChanged, queuePersonIfChangedRaw } from '../calendar/outbox.ts'
import { database } from '../db/client.ts'
import { device, person, session } from '../db/schema.ts'
import { nextPersonState } from '../people/state.ts'
import { body } from '../validate.ts'

const manager = allow({ role: 'manager' })

const outranked = 'Your role does not allow changing this person.'
const lastOwner = 'A business needs at least one owner. Make someone else an owner first.'
const stale = 'Someone else changed this person while you had them open. Reload to see the latest, then make your change again.'

/**
 * True for every person except the only active owner. It sits inside the
 * UPDATE itself, so two requests at once cannot each remove "the other" owner.
 */
const NOT_THE_LAST_OWNER = `(role <> 'owner' OR state <> 'active' OR EXISTS (
  SELECT 1 FROM person AS other WHERE other.role = 'owner' AND other.state = 'active' AND other.id <> person.id
))`

export const people = router()
  .get('/', manager, async (c) => {
    const rows = await database(c.env)
      .select()
      .from(person)
      .where(ne(person.state, 'removed'))
      .orderBy(asc(person.displayName))
    const response: PeopleResponse = {
      people: rows.map(
        (row): PersonSummary => ({
          id: row.id,
          email: row.email,
          displayName: row.displayName,
          role: row.role,
          state: row.state === 'active' ? 'active' : 'invited',
        }),
      ),
    }
    return c.json(response)
  })

  .post('/', manager, body(inviteSchema), async (c) => {
    const input = c.req.valid('json')
    const viewer = c.var.viewer
    if (!canManage(viewer.role, input.role)) return refuse(c, 403, 'forbidden', 'Your role does not allow inviting this role.')

    const db = database(c.env)
    const existing = await db.select().from(person).where(eq(person.email, input.email)).get()
    if (existing && !nextPersonState(existing.state, 'invite')) {
      const message = 'Someone with this email address is already on the team.'
      return refuse(c, 409, 'already_member', message, { email: message })
    }

    const id = existing?.id ?? crypto.randomUUID()
    const fields = { displayName: input.displayName, role: input.role, state: 'invited' as const }
    await db.batch([
      existing
        ? db.update(person).set({ ...fields, googleSub: null, pinHash: null, pinSalt: null, pinFailures: 0, pinLockedUntil: null, updatedAt: new Date().toISOString() }).where(eq(person.id, id))
        : db.insert(person).values({ id, email: input.email, ...fields }),
      audit(db, viewer, {
        action: 'person.invited',
        entity: 'person',
        entityId: id,
        detail: { email: input.email, role: input.role },
      }),
      queuePersonIfChanged(db, id),
    ])
    return c.json({ id }, 201)
  })

  .patch('/:id', manager, body(personUpdateSchema), async (c) => {
    const id = c.req.param('id')
    const input = c.req.valid('json')
    const viewer = c.var.viewer
    const db = database(c.env)

    const target = await db.select().from(person).where(eq(person.id, id)).get()
    if (!target || target.state === 'removed') return refuse(c, 404, 'not_found', 'That person is no longer on the team.')
    if (!canManage(viewer.role, target.role)) return refuse(c, 403, 'forbidden', outranked)
    if (input.role && !canManage(viewer.role, input.role)) return refuse(c, 403, 'forbidden', outranked)

    const role = input.role ?? target.role
    const displayName = input.displayName ?? target.displayName
    const [changed, , after] = await c.env.DB.batch([
      // The role read above is the one canManage judged, so the save holds only while it is still the role.
      c.env.DB.prepare(
        `UPDATE person SET role = ?1, display_name = ?2, updated_at = ?3
         WHERE id = ?4 AND role = ?5 AND (?1 = 'owner' OR ${NOT_THE_LAST_OWNER})`,
      ).bind(role, displayName, new Date().toISOString(), id, target.role),
      // The calendar's name carries the display name.
      queuePersonIfChangedRaw(c.env.DB, id),
      c.env.DB.prepare('SELECT role FROM person WHERE id = ?1').bind(id),
    ])
    if (!changed || changed.meta.changes === 0) {
      const [now] = (after?.results ?? []) as { role: string }[]
      if (now?.role !== target.role) return refuse(c, 409, 'stale', stale)
      return refuse(c, 409, 'last_owner', lastOwner)
    }

    if (role !== target.role) {
      await audit(db, viewer, {
        action: 'person.role_changed',
        entity: 'person',
        entityId: id,
        detail: { from: target.role, to: role },
      })
    }
    return c.json({ id })
  })

  .delete('/:id', manager, async (c) => {
    const id = c.req.param('id')
    const viewer = c.var.viewer
    const db = database(c.env)

    const target = await db.select().from(person).where(eq(person.id, id)).get()
    const next = target && nextPersonState(target.state, 'remove')
    if (!target || !next) return refuse(c, 404, 'not_found', 'That person is no longer on the team.')
    if (!canManage(viewer.role, target.role)) return refuse(c, 403, 'forbidden', outranked)

    const removed = sql`EXISTS (SELECT 1 FROM person WHERE id = ${id} AND state = 'removed')`
    const [changed] = await db.batch([
      db
        .update(person)
        .set({ state: next, updatedAt: new Date().toISOString(), pinHash: null, pinSalt: null, pinFailures: 0, pinLockedUntil: null })
        .where(and(eq(person.id, id), sql.raw(NOT_THE_LAST_OWNER)))
        .returning({ id: person.id }),
      auditIfChanged(db, viewer, {
        action: 'person.removed',
        entity: 'person',
        entityId: id,
        detail: { email: target.email, role: target.role },
      }),
      // Someone who leaves loses their calendar. The audit record just before exists exactly when they left.
      queuePersonIfChanged(db, id),
      db.delete(session).where(and(eq(session.personId, id), removed)),
      db
        .update(device)
        .set({ actingPersonId: null, actingUntil: null, actingTurnEnds: null })
        .where(and(eq(device.actingPersonId, id), removed)),
    ])
    if (changed.length === 0) return refuse(c, 409, 'last_owner', lastOwner)
    return c.json({ ok: true })
  })
