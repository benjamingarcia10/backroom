import { and, asc, between, eq, isNull, or } from 'drizzle-orm'
import type { MyShift, ScheduleWeekResponse, ShiftSummary } from '../../shared/api.ts'
import { specialDayFor } from '../../shared/schedule.ts'
import { addDays, type IsoDate } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { location, person, scheduleWeek, shift, specialDay } from '../db/schema.ts'
import { weekIdOf } from './week.ts'

export type ShiftRow = typeof shift.$inferSelect

export function shiftSummary(row: ShiftRow): ShiftSummary {
  return {
    id: row.id,
    personId: row.personId,
    date: row.date,
    starts: row.starts,
    ends: row.ends,
    note: row.note,
    version: row.version,
  }
}

/** The special days that can apply to one location: its own, and those for every location. */
export function specialDaysAt(locationId: string) {
  return or(eq(specialDay.locationId, locationId), isNull(specialDay.locationId))
}

export interface WeekQuery {
  locationId: string
  /** The first day of the week, already aligned to the business week start. */
  weekStart: IsoDate
  /** False for staff, who get the shifts of a published week only. */
  includeDrafts: boolean
}

/** One location's week in a single round trip. Null when the location does not exist. */
export async function loadWeek(db: Database, query: WeekQuery): Promise<ScheduleWeekResponse | null> {
  const { locationId, weekStart } = query
  const weekEnd = addDays(weekStart, 6)
  const [places, weeks, shifts, people, days] = await db.batch([
    db.select({ id: location.id }).from(location).where(eq(location.id, locationId)),
    db.select().from(scheduleWeek).where(eq(scheduleWeek.id, weekIdOf(locationId, weekStart))),
    db.select().from(shift).where(eq(shift.weekId, weekIdOf(locationId, weekStart))).orderBy(asc(shift.date), asc(shift.starts)),
    db.select({ id: person.id, displayName: person.displayName, state: person.state }).from(person).orderBy(asc(person.displayName)),
    db
      .select()
      .from(specialDay)
      .where(and(between(specialDay.date, weekStart, weekEnd), specialDaysAt(locationId)))
      .orderBy(asc(specialDay.date)),
  ])
  if (places.length === 0) return null

  const week = weeks[0]
  const state = week?.state ?? 'draft'
  const visible = query.includeDrafts || state === 'published' ? shifts : []
  const scheduled = new Set(visible.map((row) => row.personId))
  const names = new Map(people.map((row) => [row.id, row.displayName]))
  const byName = (a: ShiftRow, b: ShiftRow) =>
    a.date.localeCompare(b.date) || a.starts - b.starts || (names.get(a.personId) ?? '').localeCompare(names.get(b.personId) ?? '')

  const dates = [...new Set(days.map((day) => day.date))]
  return {
    locationId,
    weekStart,
    state,
    publishedAt: week?.publishedAt ?? null,
    people: people
      .filter((row) => row.state !== 'removed' || scheduled.has(row.id))
      .map((row) => ({ id: row.id, displayName: row.displayName })),
    shifts: visible.toSorted(byName).map(shiftSummary),
    specialDays: dates.flatMap((date) => {
      const day = specialDayFor(date, locationId, days)
      return day ? [{ date, label: day.label, opens: day.opens, closes: day.closes }] : []
    }),
  }
}

export interface PublishedShiftsQuery {
  /** First day, inclusive. */
  from: IsoDate
  /** Last day, inclusive. Open-ended when left out. */
  to?: IsoDate
  /** One person's shifts only. */
  personId?: string
  limit?: number
}

/**
 * Shifts of published weeks, at every location, in date order. "My shifts"
 * reads it for one person. The hours report reads it for a pay period and
 * adds the shifts up with `shiftMinutes`.
 */
export async function publishedShifts(db: Database, query: PublishedShiftsQuery): Promise<MyShift[]> {
  const rows = await db
    .select({ shift, locationId: scheduleWeek.locationId })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(
      and(
        eq(scheduleWeek.state, 'published'),
        between(shift.date, query.from, query.to ?? '9999-12-31'),
        query.personId ? eq(shift.personId, query.personId) : undefined,
      ),
    )
    .orderBy(asc(shift.date), asc(shift.starts))
    .limit(query.limit ?? 5000)
  return rows.map((row) => ({ ...shiftSummary(row.shift), locationId: row.locationId }))
}
