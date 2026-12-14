/**
 * Hours for the Worker. The arithmetic lives in `src/shared/schedule.ts`, so
 * a page and a report can never disagree. Import it from here in Worker code.
 */
import { and, asc, between, count, eq } from 'drizzle-orm'
import type { DraftWeek, HoursReport, PersonHours } from '../../shared/api.ts'
import { shiftMinutes } from '../../shared/schedule.ts'
import type { DateRange } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { location, person, scheduleWeek, shift } from '../db/schema.ts'
import { publishedShiftsStatement, toMyShift, type ShiftRow } from './read.ts'
import { done, refused, type Outcome } from './shifts.ts'

export { minutesByDay, minutesByPerson, shiftMinutes, totalMinutes, type ShiftTimes } from '../../shared/schedule.ts'

export interface HoursQuery {
  period: DateRange
  /** One location, or null for every location. */
  locationId: string | null
  /** One person only. Staff always name themselves. */
  personId?: string
  /** True for managers, who are told about draft weeks the report leaves out. */
  includeDrafts: boolean
  /** The most shifts to add up. Tests lower it. */
  limit?: number
}

function draftWeeksStatement(db: Database, query: HoursQuery) {
  return db
    .select({ locationId: scheduleWeek.locationId, weekStart: scheduleWeek.weekStart, shifts: count() })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(
      and(
        eq(scheduleWeek.state, 'draft'),
        between(shift.date, query.period.start, query.period.end),
        query.locationId ? eq(scheduleWeek.locationId, query.locationId) : undefined,
        query.personId ? eq(shift.personId, query.personId) : undefined,
      ),
    )
    .groupBy(scheduleWeek.id)
    .orderBy(asc(scheduleWeek.weekStart), asc(scheduleWeek.locationId))
}

/** The most shifts one report adds up. A period with more is refused, never cut short. */
export const HOURS_SHIFT_LIMIT = 5000

export interface HoursResult {
  report: HoursReport
  /** Every location's name by id, for the CSV. */
  locationNames: Map<string, string>
}

/**
 * Each person's published shifts in a pay period, with the minutes of each
 * and the sum, in one pass. Refuses a location or a person that does not
 * exist, and a period too big to read whole, so a payroll total is never
 * empty or short without saying why.
 */
export async function hoursReport(db: Database, query: HoursQuery, timeZone: string): Promise<Outcome<HoursResult>> {
  const limit = query.limit ?? HOURS_SHIFT_LIMIT
  const shiftsStatement = publishedShiftsStatement(db, {
    from: query.period.start,
    to: query.period.end,
    personId: query.personId,
    locationId: query.locationId ?? undefined,
    // One more than the limit tells a period that is too big from one that is exactly full.
    limit: limit + 1,
  })
  const peopleStatement = db.select({ id: person.id, displayName: person.displayName }).from(person)
  const placesStatement = db.select({ id: location.id, name: location.name }).from(location)
  // One round trip for all of it. Staff never learn about draft weeks, so their batch leaves that statement out.
  const [rows, people, places, drafts]: [
    Array<{ shift: ShiftRow; locationId: string }>,
    Array<{ id: string; displayName: string }>,
    Array<{ id: string; name: string }>,
    DraftWeek[],
  ] = query.includeDrafts
    ? await db.batch([shiftsStatement, peopleStatement, placesStatement, draftWeeksStatement(db, query)])
    : [...(await db.batch([shiftsStatement, peopleStatement, placesStatement])), []]

  const names = new Map(people.map((row) => [row.id, row.displayName]))
  const locationNames = new Map(places.map((row) => [row.id, row.name]))
  if (query.locationId && !locationNames.has(query.locationId)) return refused(404, 'not_found', 'That location does not exist.')
  if (query.personId && !names.has(query.personId)) return refused(404, 'not_found', 'That person does not exist.')
  if (rows.length > limit) {
    return refused(
      422,
      'too_many_shifts',
      `This pay period has more than ${limit.toLocaleString('en-US')} shifts, more than one report adds up. Choose one location.`,
    )
  }

  const byPerson = new Map<string, PersonHours>()
  let minutes = 0
  for (const row of rows) {
    const worked = toMyShift(row)
    const worth = shiftMinutes(worked, timeZone)
    let entry = byPerson.get(worked.personId)
    if (!entry) {
      entry = { personId: worked.personId, displayName: names.get(worked.personId) ?? '', minutes: 0, shifts: [] }
      byPerson.set(worked.personId, entry)
    }
    entry.shifts.push({ ...worked, minutes: worth })
    entry.minutes += worth
    minutes += worth
  }

  return done({
    report: {
      period: query.period,
      locationId: query.locationId,
      people: [...byPerson.values()].toSorted((a, b) => a.displayName.localeCompare(b.displayName)),
      minutes,
      draftWeeks: drafts,
    },
    locationNames,
  })
}
