import { and, eq } from 'drizzle-orm'
import type { Viewer } from '../../shared/api.ts'
import { roleAtLeast } from '../../shared/domain.ts'
import { mayWorkOn } from '../../shared/tasks.ts'
import type { IsoDate } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { scheduleWeek, shift } from '../db/schema.ts'

export interface Refusal {
  status: 400 | 403 | 404 | 409
  code: string
  message: string
  fields?: Record<string, string>
}

export type Outcome<Value> = { ok: true; value: Value } | { ok: false; refusal: Refusal }

export const done = <Value>(value: Value): Outcome<Value> => ({ ok: true, value })

export const refused = (status: Refusal['status'], code: string, message: string, field?: string): Outcome<never> => ({
  ok: false,
  refusal: field ? { status, code, message, fields: { [field]: message } } : { status, code, message },
})

export const NOT_ON_SHIFT = refused(
  403,
  'not_on_shift',
  'Only people on shift here today can tick this off. A manager can tick it for any day.',
)

/** Whether the actor has a published shift at the location on the date. */
export async function scheduledAt(db: Database, personId: string, locationId: string, date: IsoDate): Promise<boolean> {
  const row = await db
    .select({ id: shift.id })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(and(eq(shift.personId, personId), eq(shift.date, date), eq(scheduleWeek.locationId, locationId), eq(scheduleWeek.state, 'published')))
    .limit(1)
    .get()
  return Boolean(row)
}

/** Applies the one rule for who may tick or complete something at a place on a day. */
export async function mayWork(db: Database, actor: Viewer, place: { locationId: string; date: IsoDate }, today: IsoDate): Promise<boolean> {
  // The shift lookup is skipped where its answer cannot change the outcome.
  const scheduledThere =
    !roleAtLeast(actor.role, 'manager') && place.date === today && (await scheduledAt(db, actor.personId, place.locationId, place.date))
  return mayWorkOn({ role: actor.role, scheduledThere }, place.date, today)
}
