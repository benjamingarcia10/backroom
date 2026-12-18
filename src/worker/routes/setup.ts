import { eq } from 'drizzle-orm'
import { normalizeModules } from '../../shared/modules.ts'
import { EVERY_DAY, weekdayMask, weekdaysOf } from '../../shared/tasks.ts'
import { setupSchema } from '../../shared/schemas.ts'
import { refuse, router } from '../app.ts'
import { audit } from '../audit.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { business, person, shiftTemplate } from '../db/schema.ts'
import { body } from '../validate.ts'
import { newTemplateStatements } from '../tasks/checklist.ts'
import { locationStatements } from '../workplace.ts'

export const setup = router().post('/', allow({ role: 'owner', beforeSetup: true }), body(setupSchema), async (c) => {
  const viewer = c.var.viewer
  if (viewer.email.toLowerCase() !== c.env.OWNER_EMAIL.trim().toLowerCase()) {
    return refuse(c, 403, 'not_owner', 'Only the owner named when this app was deployed can set it up.')
  }
  if (c.var.business) return refuse(c, 409, 'already_set_up', 'This business is already set up. Change it in Settings.')

  const input = c.req.valid('json')
  const db = database(c.env)
  const modules = normalizeModules(input.modules)
  const locationIds = input.locations.map(() => crypto.randomUUID())

  try {
    // One batch is one transaction. Two wizards finishing at once cannot both
    // win, because the business table holds a single row.
    await db.batch([
      db.insert(business).values({ id: 1, ...input.business, modules }),
      ...input.locations.flatMap((location, index) => locationStatements(db, locationIds[index] ?? '', location, index)),
      ...input.shiftTemplates.map((template, index) =>
        db.insert(shiftTemplate).values({
          id: crypto.randomUUID(),
          name: template.name,
          locationId: null,
          starts: template.starts,
          ends: template.ends,
          weekdays: weekdayMask(template.weekdays),
          position: index,
        }),
      ),
      // Empty checklists named in the wizard. They make no runs until someone adds steps in Settings.
      ...(modules.includes('tasks') ? input.checklists : []).flatMap((name, position) =>
        locationIds.flatMap((locationId) =>
          newTemplateStatements(db, crypto.randomUUID(), locationId, { name, locationId, weekdays: weekdaysOf(EVERY_DAY), items: [] }, position),
        ),
      ),
      db
        .update(person)
        .set({ displayName: input.ownerName, updatedAt: new Date().toISOString() })
        .where(eq(person.id, viewer.personId)),
      audit(db, viewer, {
        action: 'business.set_up',
        entity: 'business',
        entityId: '1',
        detail: { name: input.business.name, locations: input.locations.length, modules },
      }),
    ])
  } catch (error) {
    if (await db.select({ id: business.id }).from(business).get()) {
      return refuse(c, 409, 'already_set_up', 'This business is already set up. Change it in Settings.')
    }
    throw error
  }
  return c.json({ ok: true }, 201)
})
