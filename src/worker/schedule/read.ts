import { and, asc, between, eq, gte, inArray, isNull, lte, or, sql, type AnyColumn } from 'drizzle-orm'
import type { MyShift, ScheduleWeekResponse, ShiftSummary } from '../../shared/api.ts'
import { specialDayFor } from '../../shared/schedule.ts'
import { addDays, type IsoDate } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { availabilityRule, location, person, scheduleWeek, shift, specialDay, timeOff } from '../db/schema.ts'
import { findConflicts, type ApprovedTimeOff, type AvailabilityRule } from './conflicts.ts'
import { weekIdOf } from './week.ts'

export type ShiftRow = typeof shift.$inferSelect

/** The shift with this week id is on a published week. Staff never learn of any other shift, their own included. */
export const onPublishedWeek = (weekId: AnyColumn) =>
  sql`EXISTS (SELECT 1 FROM ${scheduleWeek} WHERE ${scheduleWeek.id} = ${weekId} AND ${scheduleWeek.state} = 'published')`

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

const summaryColumns = {
  id: shift.id,
  personId: shift.personId,
  date: shift.date,
  starts: shift.starts,
  ends: shift.ends,
  note: shift.note,
  version: shift.version,
}

/** The special days that can apply to one location: its own, and those for every location. */
export function specialDaysAt(locationId: string) {
  return or(eq(specialDay.locationId, locationId), isNull(specialDay.locationId))
}

/** Availability rules, for some people or for everyone. A weekday with no row is available all day. */
export function availabilityOf(db: Database, personIds?: string[]) {
  return db
    .select({
      personId: availabilityRule.personId,
      weekday: availabilityRule.weekday,
      kind: availabilityRule.kind,
      starts: availabilityRule.starts,
      ends: availabilityRule.ends,
    })
    .from(availabilityRule)
    .where(personIds ? inArray(availabilityRule.personId, personIds) : undefined)
}

/** Approved time off that touches any day from `from` to `to`, for some people or for everyone. */
export function approvedTimeOffBetween(db: Database, from: IsoDate, to: IsoDate, personIds?: string[]) {
  return db
    .select({ id: timeOff.id, personId: timeOff.personId, firstDay: timeOff.firstDay, lastDay: timeOff.lastDay })
    .from(timeOff)
    .where(
      and(
        eq(timeOff.state, 'approved'),
        lte(timeOff.firstDay, to),
        gte(timeOff.lastDay, from),
        personIds ? inArray(timeOff.personId, personIds) : undefined,
      ),
    )
    .orderBy(asc(timeOff.firstDay))
}

export interface WeekQuery {
  locationId: string
  /** The first day of the week, already aligned to the business week start. */
  weekStart: IsoDate
  /** True for a manager, who gets draft weeks, time off, availability and conflicts. Staff get the shifts of a published week only. */
  manages: boolean
}

/** One location's week in a single round trip. Null when the location does not exist. */
export async function loadWeek(db: Database, query: WeekQuery): Promise<ScheduleWeekResponse | null> {
  const { locationId, weekStart } = query
  const weekEnd = addDays(weekStart, 6)
  const weekId = weekIdOf(locationId, weekStart)
  // A shift can overlap one that starts the day before the week or the day after it.
  const around = { from: addDays(weekStart, -1), to: addDays(weekEnd, 1) }
  // Staff get none of what follows. A limit of zero keeps the batch one shape for both. In SQLite a negative limit is no limit.
  const rows = query.manages ? -1 : 0
  const [places, shifts, people, days, nearby, rules, away] = await db.batch([
    // The location and its week in one row. The week's columns are null until the week has a row.
    db
      .select({ state: scheduleWeek.state, publishedAt: scheduleWeek.publishedAt })
      .from(location)
      .leftJoin(scheduleWeek, eq(scheduleWeek.id, weekId))
      .where(eq(location.id, locationId)),
    db.select(summaryColumns).from(shift).where(eq(shift.weekId, weekId)).orderBy(asc(shift.date), asc(shift.starts)),
    db.select({ id: person.id, displayName: person.displayName, state: person.state }).from(person).orderBy(asc(person.displayName)),
    db
      .select({ date: specialDay.date, locationId: specialDay.locationId, label: specialDay.label, opens: specialDay.opens, closes: specialDay.closes })
      .from(specialDay)
      .where(and(between(specialDay.date, weekStart, weekEnd), specialDaysAt(locationId)))
      .orderBy(asc(specialDay.date)),
    db
      .select({ id: shift.id, personId: shift.personId, date: shift.date, starts: shift.starts, ends: shift.ends })
      .from(shift)
      .where(between(shift.date, around.from, around.to))
      .limit(rows),
    availabilityOf(db).limit(rows),
    approvedTimeOffBetween(db, around.from, around.to).limit(rows),
  ])
  const week = places[0]
  if (!week) return null

  const state = week.state ?? 'draft'
  const visible = query.manages || state === 'published' ? shifts : []
  const scheduled = new Set(visible.map((row) => row.personId))
  const names = new Map(people.map((row) => [row.id, row.displayName]))
  const byName = (a: ShiftSummary, b: ShiftSummary) =>
    a.date.localeCompare(b.date) || a.starts - b.starts || (names.get(a.personId) ?? '').localeCompare(names.get(b.personId) ?? '')

  const dates = [...new Set(days.map((day) => day.date))]
  return {
    locationId,
    weekStart,
    state,
    publishedAt: week.publishedAt ?? null,
    people: people
      .filter((row) => row.state !== 'removed' || scheduled.has(row.id))
      .map((row) => ({ id: row.id, displayName: row.displayName })),
    shifts: visible.toSorted(byName),
    specialDays: dates.flatMap((date) => {
      const day = specialDayFor(date, locationId, days)
      return day ? [{ date, label: day.label, opens: day.opens, closes: day.closes }] : []
    }),
    timeOff: away satisfies ApprovedTimeOff[],
    availability: rules satisfies AvailabilityRule[],
    conflicts: findConflicts(visible, { shifts: nearby, rules, timeOff: away }),
  }
}

export interface PublishedShiftsQuery {
  /** First day, inclusive. */
  from: IsoDate
  /** Last day, inclusive. Open-ended when left out. */
  to?: IsoDate
  /** One person's shifts only. */
  personId?: string
  /** One location's shifts only. */
  locationId?: string
  limit?: number
}

/**
 * The statement behind `publishedShifts`, for a caller that sends it in a
 * `db.batch` with others. Turn its rows into shifts with `toMyShift`.
 */
export function publishedShiftsStatement(db: Database, query: PublishedShiftsQuery) {
  return db
    .select({ shift, locationId: scheduleWeek.locationId })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(
      and(
        eq(scheduleWeek.state, 'published'),
        between(shift.date, query.from, query.to ?? '9999-12-31'),
        query.personId ? eq(shift.personId, query.personId) : undefined,
        query.locationId ? eq(scheduleWeek.locationId, query.locationId) : undefined,
      ),
    )
    .orderBy(asc(shift.date), asc(shift.starts))
    .limit(query.limit ?? 5000)
}

export function toMyShift(row: { shift: ShiftRow; locationId: string }): MyShift {
  return { ...shiftSummary(row.shift), locationId: row.locationId }
}

/**
 * Shifts of published weeks, at every location, in date order. "My shifts"
 * reads it for one person. The hours report reads it for a pay period and
 * adds the shifts up with `shiftMinutes`.
 */
export async function publishedShifts(db: Database, query: PublishedShiftsQuery): Promise<MyShift[]> {
  return (await publishedShiftsStatement(db, query)).map(toMyShift)
}
