/**
 * Every write to `shift` and `schedule_week` goes through this file. A route
 * never inserts, updates or deletes either table itself.
 *
 * Each write is described as a `ScheduleChange` and stored by `commit`, in
 * one batch with its audit record. Whatever must follow every schedule
 * change, such as a calendar outbox row, is added in `commit` and nowhere else.
 */
import { and, between, eq, isNull, ne, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ShiftSummary, Viewer, WeekCopied, WeekPublished } from '../../shared/api.ts'
import { isClosure, overlapWindow, shiftsOverlap, specialDayFor, type ShiftTimes } from '../../shared/schedule.ts'
import type { ShiftInput, ShiftUpdateInput, WeekRefInput } from '../../shared/schemas.ts'
import { addDays, daysBetween, formatDate, weekStartOf, type IsoDate } from '../../shared/time.ts'
import { audit, auditIfChanged, type AuditEntry } from '../audit.ts'
import type { Database } from '../db/client.ts'
import { location, person, scheduleWeek, shift, specialDay, task } from '../db/schema.ts'
import { shiftSummary, specialDaysAt, type ShiftRow } from './read.ts'
import { isWeekStart, nextWeekState, weekIdOf } from './week.ts'

type Statement = BatchItem<'sqlite'>
type Actor = Pick<Viewer, 'personId'>

export interface WeekRef {
  weekId: string
  locationId: string
  weekStart: IsoDate
}

/** One thing that happened to the schedule. `published` says whether staff, and their calendars, can see it. */
export type ScheduleChange =
  | { kind: 'shift_created'; week: WeekRef; published: boolean; shift: ShiftTimes & { id: string; personId: string } }
  | { kind: 'shift_updated'; week: WeekRef; published: boolean; before: ShiftRow; shift: ShiftTimes & { id: string; personId: string } }
  | { kind: 'shift_removed'; week: WeekRef; published: boolean; before: ShiftRow }
  | { kind: 'week_published'; week: WeekRef }
  | { kind: 'week_copied'; week: WeekRef; from: IsoDate; copied: number; skipped: number }

interface Write {
  /** The statements that make the change. The last one decides whether a conditional change happened. */
  statements: Statement[]
  change: ScheduleChange
  /**
   * Set when the last statement names the version or state it expects and so
   * may change nothing. The audit record is then written only if it did.
   */
  conditional?: boolean
}

const times = (row: ShiftTimes & { personId: string }) => ({
  personId: row.personId,
  date: row.date,
  starts: row.starts,
  ends: row.ends,
})

function auditEntry(change: ScheduleChange): AuditEntry {
  switch (change.kind) {
    case 'shift_created':
      return { action: 'shift.created', entity: 'shift', entityId: change.shift.id, detail: times(change.shift) }
    case 'shift_updated':
      return {
        action: 'shift.updated',
        entity: 'shift',
        entityId: change.shift.id,
        detail: { from: times(change.before), to: times(change.shift) },
      }
    case 'shift_removed':
      return { action: 'shift.removed', entity: 'shift', entityId: change.before.id, detail: times(change.before) }
    case 'week_published':
      return {
        action: 'schedule_week.published',
        entity: 'schedule_week',
        entityId: change.week.weekId,
        detail: { locationId: change.week.locationId, weekStart: change.week.weekStart },
      }
    case 'week_copied':
      return {
        action: 'schedule_week.copied',
        entity: 'schedule_week',
        entityId: change.week.weekId,
        detail: { from: change.from, copied: change.copied, skipped: change.skipped },
      }
  }
}

/** Stores the writes with their audit records in one batch. Returns the rows the last statement of each write returned. */
async function commit(db: Database, actor: Actor, writes: Write[], first: Statement[] = []): Promise<unknown[][]> {
  const statements: Statement[] = [...first]
  const answers: number[] = []
  for (const write of writes) {
    statements.push(...write.statements)
    answers.push(statements.length - 1)
    const entry = auditEntry(write.change)
    statements.push(write.conditional ? auditIfChanged(db, actor, entry) : audit(db, actor, entry))
  }
  const results = (await db.batch(statements as [Statement, ...Statement[]])) as unknown[]
  return answers.map((index) => (Array.isArray(results[index]) ? (results[index] as unknown[]) : []))
}

export interface Refusal {
  status: 400 | 404 | 409
  code: string
  message: string
  fields?: Record<string, string>
}

export type Outcome<Value> = { ok: true; value: Value } | { ok: false; refusal: Refusal }

const done = <Value>(value: Value): Outcome<Value> => ({ ok: true, value })
const refused = (status: Refusal['status'], code: string, message: string, field?: string): Outcome<never> => ({
  ok: false,
  refusal: field ? { status, code, message, fields: { [field]: message } } : { status, code, message },
})

const STALE = refused(
  409,
  'stale',
  'Someone else changed this shift while you had it open. Reload to see the latest, then make your change again.',
)
const GONE = refused(404, 'not_found', 'That shift no longer exists. Reload to see the latest schedule.')
const NO_LOCATION = refused(404, 'not_found', 'That location no longer exists.')

function ensureWeek(db: Database, week: WeekRef): Statement {
  return db
    .insert(scheduleWeek)
    .values({ id: week.weekId, locationId: week.locationId, weekStart: week.weekStart })
    .onConflictDoNothing()
}

const personOf = (db: Database, id: string) =>
  db.select({ id: person.id, displayName: person.displayName, state: person.state }).from(person).where(eq(person.id, id))

const specialDaysOn = (db: Database, locationId: string, from: IsoDate, to: IsoDate = from) =>
  db.select().from(specialDay).where(and(between(specialDay.date, from, to), specialDaysAt(locationId)))

/** Every shift of one person that could overlap a shift on `date`, at any location. */
function nearbyShifts(db: Database, personId: string, date: IsoDate, exceptId = '') {
  const window = overlapWindow(date)
  return db
    .select()
    .from(shift)
    .where(and(eq(shift.personId, personId), between(shift.date, window.from, window.to), ne(shift.id, exceptId)))
}

function closedMessage(label: string, date: IsoDate): string {
  return `${label}: this location is closed on ${formatDate(date, 'full', 'en-US')}. Pick another day.`
}

function overlapMessage(name: string, date: IsoDate): string {
  return `${name} already has a shift at that time on ${formatDate(date, 'full', 'en-US')}. Change the times or pick someone else.`
}

export interface WeekSettings {
  weekStart: number
}

export async function createShift(db: Database, actor: Actor, business: WeekSettings, input: ShiftInput): Promise<Outcome<ShiftSummary>> {
  const week: WeekRef = {
    weekId: weekIdOf(input.locationId, weekStartOf(input.date, business.weekStart)),
    locationId: input.locationId,
    weekStart: weekStartOf(input.date, business.weekStart),
  }
  const [places, people, days, nearby, weeks] = await db.batch([
    db.select({ id: location.id, archivedAt: location.archivedAt }).from(location).where(eq(location.id, input.locationId)),
    personOf(db, input.personId),
    specialDaysOn(db, input.locationId, input.date),
    nearbyShifts(db, input.personId, input.date),
    db.select({ state: scheduleWeek.state }).from(scheduleWeek).where(eq(scheduleWeek.id, week.weekId)),
  ])
  if (!places[0] || places[0].archivedAt) return refused(400, 'invalid', 'Choose a location from the list.', 'locationId')
  const who = people[0]
  if (!who || who.state === 'removed') return refused(400, 'invalid', 'Choose someone who is on the team.', 'personId')
  const special = specialDayFor(input.date, input.locationId, days)
  if (special && isClosure(special)) return refused(409, 'closed', closedMessage(special.label, input.date), 'date')
  if (nearby.some((other) => shiftsOverlap(input, other))) return refused(409, 'overlap', overlapMessage(who.displayName, input.date), 'starts')

  const row = {
    id: crypto.randomUUID(),
    weekId: week.weekId,
    personId: input.personId,
    date: input.date,
    starts: input.starts,
    ends: input.ends,
    note: input.note,
  }
  await commit(
    db,
    actor,
    [{ statements: [db.insert(shift).values(row)], change: { kind: 'shift_created', week, published: weeks[0]?.state === 'published', shift: row } }],
    [ensureWeek(db, week)],
  )
  const { weekId: _weekId, ...created } = row
  return done({ ...created, version: 1 })
}

async function shiftWithWeek(db: Database, id: string) {
  const row = await db
    .select({ shift, week: scheduleWeek })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(eq(shift.id, id))
    .get()
  if (!row) return null
  const week: WeekRef = { weekId: row.week.id, locationId: row.week.locationId, weekStart: row.week.weekStart }
  return { before: row.shift, week, published: row.week.state === 'published' }
}

export async function updateShift(db: Database, actor: Actor, id: string, input: ShiftUpdateInput): Promise<Outcome<ShiftSummary>> {
  const found = await shiftWithWeek(db, id)
  if (!found) return GONE
  const { before, week, published } = found
  if (before.version !== input.version) return STALE

  const offset = daysBetween(week.weekStart, input.date)
  if (offset < 0 || offset > 6) return refused(400, 'invalid', 'Pick a day in the same week.', 'date')

  const [people, days, nearby] = await db.batch([
    personOf(db, input.personId),
    specialDaysOn(db, week.locationId, input.date),
    nearbyShifts(db, input.personId, input.date, id),
  ])
  const who = people[0]
  // Someone who has left keeps the shifts they worked, and those stay editable for the hours record.
  if (!who || (who.state === 'removed' && input.personId !== before.personId)) {
    return refused(400, 'invalid', 'Choose someone who is on the team.', 'personId')
  }
  const special = specialDayFor(input.date, week.locationId, days)
  if (special && isClosure(special) && input.date !== before.date) {
    return refused(409, 'closed', closedMessage(special.label, input.date), 'date')
  }
  if (nearby.some((other) => shiftsOverlap(input, other))) return refused(409, 'overlap', overlapMessage(who.displayName, input.date), 'starts')

  const fields = { personId: input.personId, date: input.date, starts: input.starts, ends: input.ends, note: input.note }
  // Open tasks follow the shift to its new day; done ones keep the day they were done on.
  // It runs before the shift update, so it repeats that update's version check.
  const moveTasks =
    input.date === before.date
      ? []
      : [
          db
            .update(task)
            .set({ date: input.date })
            .where(
              and(
                eq(task.shiftId, id),
                isNull(task.doneAt),
                sql`exists (select 1 from ${shift} where ${shift.id} = ${id} and ${shift.version} = ${input.version})`,
              ),
            ),
        ]
  const [updated] = await commit(db, actor, [
    {
      statements: [
        ...moveTasks,
        db
          .update(shift)
          .set({ ...fields, version: sql`${shift.version} + 1`, updatedAt: new Date().toISOString() })
          .where(and(eq(shift.id, id), eq(shift.version, input.version)))
          .returning(),
      ],
      change: { kind: 'shift_updated', week, published, before, shift: { id, ...fields } },
      conditional: true,
    },
  ])
  const row = updated?.[0] as ShiftRow | undefined
  return row ? done(shiftSummary(row)) : STALE
}

export async function removeShift(db: Database, actor: Actor, id: string, version: number): Promise<Outcome<{ id: string }>> {
  const found = await shiftWithWeek(db, id)
  if (!found) return GONE
  const { before, week, published } = found
  if (before.version !== version) return STALE
  const [removed] = await commit(db, actor, [
    {
      statements: [db.delete(shift).where(and(eq(shift.id, id), eq(shift.version, version))).returning({ id: shift.id })],
      change: { kind: 'shift_removed', week, published, before },
      conditional: true,
    },
  ])
  return removed?.length ? done({ id }) : STALE
}

async function weekOf(db: Database, business: WeekSettings, input: WeekRefInput) {
  if (!isWeekStart(input.weekStart, business.weekStart)) {
    return refused(400, 'invalid', 'That date is not the first day of a week.', 'weekStart')
  }
  const week: WeekRef = { weekId: weekIdOf(input.locationId, input.weekStart), ...input }
  const [places, weeks] = await db.batch([
    db.select({ id: location.id }).from(location).where(eq(location.id, input.locationId)),
    db.select().from(scheduleWeek).where(eq(scheduleWeek.id, week.weekId)),
  ])
  if (places.length === 0) return NO_LOCATION
  return done({ week, row: weeks[0] ?? null })
}

/** Publishes one location's week. Publishing a published week changes nothing and is not an error. */
export async function publishWeek(db: Database, actor: Actor, business: WeekSettings, input: WeekRefInput): Promise<Outcome<WeekPublished>> {
  const found = await weekOf(db, business, input)
  if (!found.ok) return found
  const { week, row } = found.value
  const next = nextWeekState(row?.state ?? 'draft', 'publish')
  if (!next) return done({ state: row?.state ?? 'draft', publishedAt: row?.publishedAt ?? null })

  const publishedAt = new Date().toISOString()
  const stamp = { state: next, publishedAt, publishedBy: actor.personId, updatedAt: publishedAt }
  await commit(db, actor, [
    {
      statements: [
        db
          .insert(scheduleWeek)
          .values({ id: week.weekId, locationId: week.locationId, weekStart: week.weekStart, ...stamp })
          // Two managers pressing Publish at once publish the week once.
          .onConflictDoUpdate({ target: scheduleWeek.id, set: stamp, setWhere: eq(scheduleWeek.state, 'draft') }),
      ],
      change: { kind: 'week_published', week },
      conditional: true,
    },
  ])
  const stored = await db.select().from(scheduleWeek).where(eq(scheduleWeek.id, week.weekId)).get()
  return done({ state: stored?.state ?? next, publishedAt: stored?.publishedAt ?? publishedAt })
}

// D1 binds at most 100 values in one statement, and a shift row has seven.
const ROWS_PER_INSERT = 12

/**
 * Copies the week before into an empty draft week, each shift to the same
 * weekday. A shift is left out when its day is now a closure, its person has
 * left the team, or the person already works then at another location.
 */
export async function copyWeek(db: Database, actor: Actor, business: WeekSettings, input: WeekRefInput): Promise<Outcome<WeekCopied>> {
  const found = await weekOf(db, business, input)
  if (!found.ok) return found
  const { week, row: target } = found.value
  if (target?.state === 'published') {
    return refused(409, 'published', 'This week is already published. Add shifts to it one at a time.')
  }
  const from = addDays(week.weekStart, -7)
  const weekEnd = addDays(week.weekStart, 6)
  const [source, existing, people, days, elsewhere] = await db.batch([
    db.select().from(shift).where(eq(shift.weekId, weekIdOf(week.locationId, from))),
    db.select({ id: shift.id }).from(shift).where(eq(shift.weekId, week.weekId)).limit(1),
    db.select({ id: person.id, state: person.state }).from(person),
    specialDaysOn(db, week.locationId, week.weekStart, weekEnd),
    db.select().from(shift).where(between(shift.date, addDays(week.weekStart, -1), addDays(weekEnd, 1))),
  ])
  if (existing.length > 0) {
    return refused(409, 'not_empty', 'This week already has shifts. Copying only fills an empty week.')
  }
  if (source.length === 0) return refused(409, 'nothing_to_copy', 'Last week has no shifts to copy.')

  const onTeam = new Set(people.filter((member) => member.state !== 'removed').map((member) => member.id))
  const rows = source
    .map((original) => ({
      id: crypto.randomUUID(),
      weekId: week.weekId,
      personId: original.personId,
      date: addDays(original.date, 7),
      starts: original.starts,
      ends: original.ends,
      note: original.note,
    }))
    .filter((copy) => {
      const special = specialDayFor(copy.date, week.locationId, days)
      return (
        onTeam.has(copy.personId) &&
        !(special && isClosure(special)) &&
        !elsewhere.some((other) => other.personId === copy.personId && shiftsOverlap(copy, other))
      )
    })
  const result: WeekCopied = { copied: rows.length, skipped: source.length - rows.length }

  const inserts: Statement[] = []
  for (let index = 0; index < rows.length; index += ROWS_PER_INSERT) {
    inserts.push(db.insert(shift).values(rows.slice(index, index + ROWS_PER_INSERT)))
  }
  await commit(db, actor, [{ statements: inserts, change: { kind: 'week_copied', week, from, ...result } }], [ensureWeek(db, week)])
  return done(result)
}
