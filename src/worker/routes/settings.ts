import { and, count, eq, isNull, sql } from 'drizzle-orm'
import type { SettingsResponse } from '../../shared/api.ts'
import { normalizeModules } from '../../shared/modules.ts'
import { weekdayMask } from '../../shared/tasks.ts'
import { todayIn } from '../../shared/time.ts'
import {
  businessSchema,
  locationSchema,
  modulesSchema,
  shiftTemplateSchema,
  specialDaySchema,
} from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { audit, auditIfChanged } from '../audit.ts'
import { allow } from '../auth/guard.ts'
import { queueBusinessChange, queueLocationChange } from '../calendar/outbox.ts'
import { database, type Database } from '../db/client.ts'
import { business, device, location, shiftTemplate, specialDay } from '../db/schema.ts'
import { body } from '../validate.ts'
import { loadWorkplace, locationStatements } from '../workplace.ts'
import { businessSummary } from './bootstrap.ts'

const owner = allow({ role: 'owner' })

const now = () => new Date().toISOString()

async function knownLocation(db: Database, id: string | null): Promise<boolean> {
  if (id === null) return true
  return Boolean(await db.select({ id: location.id }).from(location).where(eq(location.id, id)).get())
}

const noSuchLocation = { locationId: 'Choose a location from the list.' }

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(`${error.message} ${String(error.cause ?? '')}`)
}

export const settings = router()
  .get('/', owner, async (c) => {
    const response: SettingsResponse = {
      business: businessSummary(c.var.business),
      ...(await loadWorkplace(database(c.env), { includeArchived: true })),
    }
    return c.json(response)
  })

  .put('/business', owner, body(businessSchema), async (c) => {
    const input = c.req.valid('json')
    const db = database(c.env)
    const before = businessSummary(c.var.business)
    const today = [todayIn(before.timeZone), todayIn(input.timeZone)].toSorted()[0] ?? todayIn(input.timeZone)
    // Weeks are keyed by their first day, so a new week start would orphan every week already built.
    const saves = sql`${business.weekStart} = ${input.weekStart} OR NOT EXISTS (SELECT 1 FROM schedule_week)`
    const [queueShifts, queuePeople] = queueBusinessChange(db, { name: input.name, timeZone: input.timeZone }, today, saves)
    const [, , updated] = await db.batch([
      // Before the update, so the calendar statements compare with the values it replaces.
      queueShifts,
      queuePeople,
      db
        .update(business)
        .set({ ...input, updatedAt: now() })
        .where(saves),
      auditIfChanged(db, c.var.viewer, {
        action: 'business.updated',
        entity: 'business',
        entityId: '1',
        detail: {
          from: {
            name: before.name,
            timeZone: before.timeZone,
            weekStart: before.weekStart,
            payPeriod: before.payPeriod,
            payPeriodAnchor: before.payPeriodAnchor,
          },
          to: input,
        },
      }),
    ])
    if (updated.meta.changes === 0) {
      const message = 'The week start can only be chosen before the first week is built.'
      return refuse(c, 409, 'week_start_locked', message, { weekStart: message })
    }
    return c.json({ ok: true })
  })

  .put('/modules', owner, body(modulesSchema), async (c) => {
    const db = database(c.env)
    const modules = normalizeModules(c.req.valid('json').modules)
    await db.batch([
      db.update(business).set({ modules, updatedAt: now() }),
      audit(db, c.var.viewer, {
        action: 'business.modules_changed',
        entity: 'business',
        entityId: '1',
        detail: { from: businessSummary(c.var.business).modules, to: modules },
      }),
    ])
    return c.json({ modules })
  })

  .post('/locations', owner, body(locationSchema), async (c) => {
    const input = c.req.valid('json')
    const db = database(c.env)
    const id = crypto.randomUUID()
    const existing = await db.select({ total: count() }).from(location).get()
    await db.batch([
      ...locationStatements(db, id, input, existing?.total ?? 0),
      audit(db, c.var.viewer, { action: 'location.added', entity: 'location', entityId: id, detail: { name: input.name } }),
    ])
    return c.json({ id }, 201)
  })
  .put('/locations/:id', owner, body(locationSchema), async (c) => {
    const id = c.req.param('id')
    const input = c.req.valid('json')
    const db = database(c.env)
    if (!(await db.select({ id: location.id }).from(location).where(eq(location.id, id)).get())) {
      return refuse(c, 404, 'not_found', 'That location no longer exists.')
    }
    const [insert, ...rest] = locationStatements(db, id, input)
    await db.batch([
      queueLocationChange(db, id, { name: input.name, address: input.address }, todayIn(c.var.business.timeZone)),
      // The row exists, so only the upsert's update half runs and the position stays.
      insert,
      ...rest,
      db.update(location).set({ archivedAt: null }).where(eq(location.id, id)),
      audit(db, c.var.viewer, { action: 'location.updated', entity: 'location', entityId: id, detail: { name: input.name } }),
    ])
    return c.json({ id })
  })
  .delete('/locations/:id', owner, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const row = await db.select().from(location).where(eq(location.id, id)).get()
    if (!row) return refuse(c, 404, 'not_found', 'That location no longer exists.')
    // Archived, not deleted, so schedules that already point at the location keep their history.
    const [archived] = await db.batch([
      db
        .update(location)
        .set({ archivedAt: now() })
        .where(and(eq(location.id, id), sql`EXISTS (SELECT 1 FROM location AS other WHERE other.archived_at IS NULL AND other.id <> location.id)`))
        .returning({ id: location.id }),
      auditIfChanged(db, c.var.viewer, { action: 'location.archived', entity: 'location', entityId: id, detail: { name: row.name } }),
      // Its tablets are signed out for good, so restoring the location later brings none of them back.
      db
        .update(device)
        .set({ revokedAt: now(), tokenHash: null, actingPersonId: null, actingUntil: null, actingTurnEnds: null })
        .where(and(eq(device.locationId, id), isNull(device.revokedAt), sql`changes() > 0`)),
    ])
    if (archived.length === 0) {
      return refuse(c, 409, 'last_location', 'A business needs at least one location. Add another before archiving this one.')
    }
    return c.json({ ok: true })
  })

  .post('/shift-templates', owner, body(shiftTemplateSchema), async (c) => {
    const input = c.req.valid('json')
    const db = database(c.env)
    if (!(await knownLocation(db, input.locationId))) return refuse(c, 400, 'invalid', noSuchLocation.locationId, noSuchLocation)
    const id = crypto.randomUUID()
    const existing = await db.select({ total: count() }).from(shiftTemplate).get()
    await db.batch([
      db.insert(shiftTemplate).values({ id, ...input, weekdays: weekdayMask(input.weekdays), position: existing?.total ?? 0 }),
      audit(db, c.var.viewer, {
        action: 'shift_template.added',
        entity: 'shift_template',
        entityId: id,
        detail: { name: input.name },
      }),
    ])
    return c.json({ id }, 201)
  })
  .put('/shift-templates/:id', owner, body(shiftTemplateSchema), async (c) => {
    const id = c.req.param('id')
    const input = c.req.valid('json')
    const db = database(c.env)
    if (!(await knownLocation(db, input.locationId))) return refuse(c, 400, 'invalid', noSuchLocation.locationId, noSuchLocation)
    const [updated] = await db.batch([
      db.update(shiftTemplate).set({ ...input, weekdays: weekdayMask(input.weekdays) }).where(eq(shiftTemplate.id, id)).returning({ id: shiftTemplate.id }),
      audit(db, c.var.viewer, {
        action: 'shift_template.updated',
        entity: 'shift_template',
        entityId: id,
        detail: { name: input.name },
      }),
    ])
    if (updated.length === 0) return refuse(c, 404, 'not_found', 'That shift no longer exists.')
    return c.json({ id })
  })
  .delete('/shift-templates/:id', owner, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const [removed] = await db.batch([
      db.delete(shiftTemplate).where(eq(shiftTemplate.id, id)).returning({ name: shiftTemplate.name }),
      audit(db, c.var.viewer, { action: 'shift_template.removed', entity: 'shift_template', entityId: id }),
    ])
    if (removed.length === 0) return refuse(c, 404, 'not_found', 'That shift no longer exists.')
    return c.json({ ok: true })
  })

  .post('/special-days', owner, body(specialDaySchema), async (c) => {
    const { closed: _closed, ...input } = c.req.valid('json')
    const db = database(c.env)
    if (!(await knownLocation(db, input.locationId))) return refuse(c, 400, 'invalid', noSuchLocation.locationId, noSuchLocation)
    const id = crypto.randomUUID()
    try {
      await db.batch([
        db.insert(specialDay).values({ id, ...input }),
        audit(db, c.var.viewer, {
          action: 'special_day.added',
          entity: 'special_day',
          entityId: id,
          detail: { date: input.date, label: input.label },
        }),
      ])
    } catch (error) {
      if (isUniqueViolation(error)) return refuse(c, 409, 'duplicate', duplicateDay.date, duplicateDay)
      throw error
    }
    return c.json({ id }, 201)
  })
  .put('/special-days/:id', owner, body(specialDaySchema), async (c) => {
    const id = c.req.param('id')
    const { closed: _closed, ...input } = c.req.valid('json')
    const db = database(c.env)
    if (!(await knownLocation(db, input.locationId))) return refuse(c, 400, 'invalid', noSuchLocation.locationId, noSuchLocation)
    try {
      const [updated] = await db.batch([
        db.update(specialDay).set(input).where(eq(specialDay.id, id)).returning({ id: specialDay.id }),
        audit(db, c.var.viewer, {
          action: 'special_day.updated',
          entity: 'special_day',
          entityId: id,
          detail: { date: input.date, label: input.label },
        }),
      ])
      if (updated.length === 0) return refuse(c, 404, 'not_found', 'That day no longer exists.')
    } catch (error) {
      if (isUniqueViolation(error)) return refuse(c, 409, 'duplicate', duplicateDay.date, duplicateDay)
      throw error
    }
    return c.json({ id })
  })
  .delete('/special-days/:id', owner, async (c) => {
    const id = c.req.param('id')
    const db = database(c.env)
    const [removed] = await db.batch([
      db.delete(specialDay).where(eq(specialDay.id, id)).returning({ id: specialDay.id }),
      audit(db, c.var.viewer, { action: 'special_day.removed', entity: 'special_day', entityId: id }),
    ])
    if (removed.length === 0) return refuse(c, 404, 'not_found', 'That day no longer exists.')
    return c.json({ ok: true })
  })

const duplicateDay = { date: 'This date already has special hours for that location. Edit the existing entry.' }
