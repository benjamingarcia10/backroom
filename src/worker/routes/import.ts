import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { ImportCommitResponse, ImportContextResponse } from '../../shared/api.ts'
import { importChunkSchema } from '../../shared/importFormat.ts'
import { todayIn } from '../../shared/time.ts'
import { refuse, router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { calendarAccount, location, person } from '../db/schema.ts'
import { planImport } from '../import/schedule.ts'
import { importShifts } from '../schedule/shifts.ts'
import { body } from '../validate.ts'

/** Importing history is the owner's: it writes a year of shifts at once. A shared device is refused, as it is every route that does not name it. */
const owner = allow({ role: 'owner', module: 'schedule' })

/** A full part of a real file is a few kilobytes. This stops an oversized request before it is parsed. */
const limited = bodyLimit({
  maxSize: 128 * 1024,
  onError: (c: Context) => refuse(c, 413, 'too_large', 'That part of the file is too large. Keep each cell short and try again.'),
})

export const importer = router()
  .get('/', owner, async (c) => {
    const db = database(c.env)
    const [people, places, accounts] = await db.batch([
      db.select({ id: person.id, name: person.displayName, email: person.email, state: person.state }).from(person).orderBy(person.displayName),
      db.select({ id: location.id, name: location.name, archivedAt: location.archivedAt }).from(location).orderBy(location.position),
      db.select({ id: calendarAccount.id }).from(calendarAccount).limit(1),
    ])
    const response: ImportContextResponse = {
      people,
      locations: places.map(({ archivedAt, ...place }) => ({ ...place, archived: archivedAt !== null })),
      today: todayIn(c.var.business.timeZone),
      calendarConnected: accounts.length > 0,
    }
    return c.json(response)
  })

  .post('/preview', owner, limited, body(importChunkSchema), async (c) => {
    const planned = await planImport(database(c.env), c.var.business, c.req.valid('json'), todayIn(c.var.business.timeZone))
    if (!planned.ok) return refuse(c, planned.refusal.status, planned.refusal.code, planned.refusal.message, planned.refusal.fields)
    return c.json(planned.value.preview)
  })

  .post('/commit', owner, limited, body(importChunkSchema), async (c) => {
    const db = database(c.env)
    const today = todayIn(c.var.business.timeZone)
    const planned = await planImport(db, c.var.business, c.req.valid('json'), today)
    if (!planned.ok) return refuse(c, planned.refusal.status, planned.refusal.code, planned.refusal.message, planned.refusal.fields)
    const plan = planned.value
    const created = await importShifts(db, c.var.viewer, { shifts: plan.shifts, weeks: plan.weeks, today, flagged: plan.flagged.size, overrode: plan.overrode })
    const rows = plan.preview.rows
    const response: ImportCommitResponse = {
      created: created.length,
      // A shift planned here that another import stored first is counted as there already.
      existing: rows.filter((row) => row.status === 'exists').length + plan.shifts.length - created.length,
      flagged: created.filter((id) => plan.flagged.has(id)).length,
      notImported: rows.filter((row) => row.status !== 'create' && row.status !== 'exists').length,
      lands: { visible: 0, draft: 0, history: 0 },
    }
    for (const id of created) {
      const where = plan.lands.get(id)
      if (where) response.lands[where] += 1
    }
    return c.json(response)
  })
