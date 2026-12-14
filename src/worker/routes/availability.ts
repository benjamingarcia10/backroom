import { asc, eq } from 'drizzle-orm'
import type { AvailabilityResponse } from '../../shared/api.ts'
import { canEditAvailability } from '../../shared/domain.ts'
import { availabilitySchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { audit } from '../audit.ts'
import { allow } from '../auth/guard.ts'
import { database, type Database } from '../db/client.ts'
import { availabilityRule, person } from '../db/schema.ts'
import { body } from '../validate.ts'

const staff = allow({ role: 'staff', module: 'time_off' })

const notYours = 'You can change your own availability. A manager can change anyone\'s.'

async function onTeam(db: Database, personId: string): Promise<boolean> {
  const found = await db.select({ state: person.state }).from(person).where(eq(person.id, personId)).get()
  return Boolean(found && found.state !== 'removed')
}

export const availability = router()
  .get('/:personId', staff, async (c) => {
    const personId = c.req.param('personId')
    const db = database(c.env)
    if (!(await onTeam(db, personId))) return refuse(c, 404, 'not_found', 'That person is no longer on the team.')
    if (!canEditAvailability(c.var.viewer, personId)) return refuse(c, 403, 'forbidden', notYours)
    const rules = await db.select().from(availabilityRule).where(eq(availabilityRule.personId, personId)).orderBy(asc(availabilityRule.weekday))
    const response: AvailabilityResponse = {
      personId,
      days: rules.map((rule) => ({ weekday: rule.weekday, kind: rule.kind, starts: rule.starts, ends: rule.ends })),
    }
    return c.json(response)
  })

  .put('/:personId', staff, body(availabilitySchema), async (c) => {
    const personId = c.req.param('personId')
    const db = database(c.env)
    if (!(await onTeam(db, personId))) return refuse(c, 404, 'not_found', 'That person is no longer on the team.')
    if (!canEditAvailability(c.var.viewer, personId)) return refuse(c, 403, 'forbidden', notYours)

    // Only the days that differ from "available all day" are stored.
    const days = c.req.valid('json').days.flatMap((day) => (day.kind === 'available' ? [] : [{ ...day, kind: day.kind }]))
    await db.batch([
      db.delete(availabilityRule).where(eq(availabilityRule.personId, personId)),
      ...(days.length > 0 ? [db.insert(availabilityRule).values(days.map((day) => ({ personId, ...day })))] : []),
      audit(db, c.var.viewer, { action: 'availability.updated', entity: 'availability_rule', entityId: personId, detail: { days } }),
    ])
    const response: AvailabilityResponse = { personId, days }
    return c.json(response)
  })
