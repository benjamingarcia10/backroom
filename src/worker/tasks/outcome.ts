import { and, eq } from 'drizzle-orm'
import { mayWorkOn, roleAtLeast, WORK_GRACE_MINUTES } from '../../shared/domain.ts'
import { formatDuration, todayIn, type IsoDate } from '../../shared/time.ts'
import type { Actor } from '../auth/acting.ts'
import type { Database } from '../db/client.ts'
import { scheduleWeek, shift } from '../db/schema.ts'

export interface Refusal {
  status: 400 | 403 | 404 | 409 | 429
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
  `Only people on shift here that day can tick this off, until ${formatDuration(WORK_GRACE_MINUTES)} after their shift ends. A manager can tick it for any day from their own phone or computer.`,
)

/** The moment a request is handled, and the business time zone that gives it a date. */
export interface Clock {
  now: Date
  timeZone: string
}

/** The actor's published shifts at the location on the date. */
function shiftsAt(db: Database, personId: string, locationId: string, date: IsoDate) {
  return db
    .select({ date: shift.date, starts: shift.starts, ends: shift.ends })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(and(eq(shift.personId, personId), eq(shift.date, date), eq(scheduleWeek.locationId, locationId), eq(scheduleWeek.state, 'published')))
    .all()
}

/**
 * Applies the one rule for who may tick or complete something at a place on
 * a day. A shared device works only for its own location, whoever is at it,
 * and `actingPerson` has already given its actor the device's role.
 */
export async function mayWork(db: Database, actor: Actor, place: { locationId: string; date: IsoDate }, clock: Clock): Promise<boolean> {
  if (actor.device && actor.device.locationId !== place.locationId) return false
  // The shift lookup is skipped where its answer cannot change the outcome.
  const lookUp = !roleAtLeast(actor.role, 'manager') && place.date <= todayIn(clock.timeZone, clock.now)
  const shiftsThere = lookUp ? await shiftsAt(db, actor.personId, place.locationId, place.date) : []
  return mayWorkOn({ role: actor.role, shiftsThere }, place.date, clock.now, clock.timeZone)
}
