/**
 * Hours for the Worker. The arithmetic lives in `src/shared/schedule.ts`, so
 * a page and a report can never disagree. Import it from here in Worker code.
 */
import { and, asc, between, count, eq } from 'drizzle-orm'
import type { DraftWeek, HoursReport, PersonHours } from '../../shared/api.ts'
import { shiftMinutes } from '../../shared/schedule.ts'
import type { DateRange } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { person, scheduleWeek, shift } from '../db/schema.ts'
import { publishedShiftsStatement, toMyShift, type ShiftRow } from './read.ts'

export { minutesByDay, minutesByPerson, shiftMinutes, totalMinutes, type ShiftTimes } from '../../shared/schedule.ts'

export interface HoursQuery {
  period: DateRange
  /** One location, or null for every location. */
  locationId: string | null
  /** One person only. Staff always name themselves. */
  personId?: string
  /** True for managers, who are told about draft weeks the report leaves out. */
  includeDrafts: boolean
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

/** Each person's published shifts in a pay period, with the minutes of each and the sum, in one pass. */
export async function hoursReport(db: Database, query: HoursQuery, timeZone: string): Promise<HoursReport> {
  const shiftsStatement = publishedShiftsStatement(db, {
    from: query.period.start,
    to: query.period.end,
    personId: query.personId,
    locationId: query.locationId ?? undefined,
  })
  const peopleStatement = db.select({ id: person.id, displayName: person.displayName }).from(person)
  // One round trip for all of it. Staff never learn about draft weeks, so their batch leaves that statement out.
  const [rows, people, drafts]: [Array<{ shift: ShiftRow; locationId: string }>, Array<{ id: string; displayName: string }>, DraftWeek[]] =
    query.includeDrafts
      ? await db.batch([shiftsStatement, peopleStatement, draftWeeksStatement(db, query)])
      : [...(await db.batch([shiftsStatement, peopleStatement])), []]
  const shifts = rows.map(toMyShift)

  const names = new Map(people.map((row) => [row.id, row.displayName]))
  const byPerson = new Map<string, PersonHours>()
  let minutes = 0
  for (const row of shifts) {
    const worth = shiftMinutes(row, timeZone)
    let entry = byPerson.get(row.personId)
    if (!entry) {
      entry = { personId: row.personId, displayName: names.get(row.personId) ?? '', minutes: 0, shifts: [] }
      byPerson.set(row.personId, entry)
    }
    entry.shifts.push({ ...row, minutes: worth })
    entry.minutes += worth
    minutes += worth
  }

  return {
    period: query.period,
    locationId: query.locationId,
    people: [...byPerson.values()].toSorted((a, b) => a.displayName.localeCompare(b.displayName)),
    minutes,
    draftWeeks: drafts,
  }
}
