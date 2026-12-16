/**
 * Every write to `shift` and `schedule_week` goes through this file. A route
 * never inserts, updates or deletes either table itself.
 *
 * Each write is described as a `ScheduleChange` and stored by `commit`, in
 * one batch with its audit record. Whatever must follow every schedule
 * change, such as a calendar outbox row, is added in `commit` and nowhere else.
 */
import { and, between, eq, isNull, ne, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { ShiftSummary, Viewer, WeekCopied, WeekPublished } from '../../shared/api.ts'
import { isClosure, overlapWindow, specialDayFor, type ShiftTimes } from '../../shared/schedule.ts'
import type { ShiftInput, ShiftUpdateInput, WeekRefInput } from '../../shared/schemas.ts'
import { addDays, daysBetween, formatDate, weekStartOf, type IsoDate } from '../../shared/time.ts'
import { audit, auditIfChanged, type AuditEntry } from '../audit.ts'
import { queueImportedShifts, queueShiftIfChanged, queueWeekIfChanged } from '../calendar/outbox.ts'
import type { Database } from '../db/client.ts'
import { location, person, scheduleWeek, shift, specialDay, task } from '../db/schema.ts'
import { conflictReason, findConflicts, type Conflict, type ConflictKind } from './conflicts.ts'
import { approvedTimeOffBetween, availabilityOf, onPublishedWeek, shiftSummary, specialDaysAt, type ShiftRow } from './read.ts'
import { isWeekStart, nextWeekState, weekIdOf } from './week.ts'

type Statement = BatchItem<'sqlite'>
type Actor = Pick<Viewer, 'personId'>

export interface WeekRef {
  weekId: string
  locationId: string
  weekStart: IsoDate
}

/**
 * One thing that happened to the schedule. `published` says whether staff could
 * see it when the save read the week. The calendar row reads it again inside
 * the batch, because the week may change state in between.
 */
export type ScheduleChange =
  | { kind: 'shift_created'; week: WeekRef; published: boolean; shift: ShiftTimes & { id: string; personId: string }; overrode: ConflictKind[] }
  | {
      kind: 'shift_updated'
      week: WeekRef
      published: boolean
      before: ShiftRow
      shift: ShiftTimes & { id: string; personId: string }
      overrode: ConflictKind[]
    }
  | { kind: 'shift_removed'; week: WeekRef; published: boolean; before: ShiftRow }
  | { kind: 'week_published'; week: WeekRef }
  | { kind: 'week_copied'; week: WeekRef; from: IsoDate; copied: number; skipped: number; flagged: number }
  | { kind: 'shifts_imported'; ids: string[]; today: IsoDate; rows: number; flagged: number; overrode: ConflictKind[]; weeksPublished: number; first: IsoDate; last: IsoDate }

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

/** The conflicts a manager saved over, kept in the audit record. Nothing is added when there were none. */
const overridden = (kinds: ConflictKind[]) => (kinds.length > 0 ? { overrode: kinds } : {})

const times = (row: ShiftTimes & { personId: string }) => ({
  personId: row.personId,
  date: row.date,
  starts: row.starts,
  ends: row.ends,
})

function auditEntry(change: ScheduleChange): AuditEntry {
  switch (change.kind) {
    case 'shift_created':
      return { action: 'shift.created', entity: 'shift', entityId: change.shift.id, detail: { ...times(change.shift), ...overridden(change.overrode) } }
    case 'shift_updated':
      return {
        action: 'shift.updated',
        entity: 'shift',
        entityId: change.shift.id,
        detail: { from: times(change.before), to: times(change.shift), ...overridden(change.overrode) },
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
        detail: { from: change.from, copied: change.copied, skipped: change.skipped, flagged: change.flagged },
      }
    case 'shifts_imported':
      return {
        action: 'schedule.imported',
        entity: 'shift',
        detail: {
          rows: change.rows,
          first: change.first,
          last: change.last,
          flagged: change.flagged,
          weeksPublished: change.weeksPublished,
          ...overridden(change.overrode),
        },
      }
  }
}

/**
 * The calendar outbox row for a change, placed straight after its audit
 * record. That record exists exactly when the change took effect, so the
 * row's `changes() > 0` reads the same answer. A copy fills a draft week,
 * which no calendar shows until it is published.
 */
function calendarRow(db: Database, change: ScheduleChange): Statement[] {
  switch (change.kind) {
    case 'shift_created':
    case 'shift_updated':
      return [queueShiftIfChanged(db, change.shift.id, change.week.weekId)]
    case 'shift_removed':
      return [queueShiftIfChanged(db, change.before.id, change.week.weekId)]
    case 'week_published':
      return [queueWeekIfChanged(db, change.week.weekId)]
    case 'week_copied':
      return []
    case 'shifts_imported':
      return [queueImportedShifts(db, change.ids, change.today)]
  }
}

/** Stores the writes with their audit records and calendar rows in one batch. Returns the rows the last statement of each write returned. */
async function commit(db: Database, actor: Actor, writes: Write[], first: Statement[] = [], last: Statement[] = []): Promise<unknown[][]> {
  const statements: Statement[] = [...first]
  const answers: number[] = []
  for (const write of writes) {
    statements.push(...write.statements)
    answers.push(statements.length - 1)
    const entry = auditEntry(write.change)
    statements.push(write.conditional ? auditIfChanged(db, actor, entry) : audit(db, actor, entry), ...calendarRow(db, write.change))
  }
  statements.push(...last)
  const results = (await db.batch(statements as [Statement, ...Statement[]])) as unknown[]
  return answers.map((index) => (Array.isArray(results[index]) ? (results[index] as unknown[]) : []))
}

export interface Refusal {
  status: 400 | 404 | 409 | 422
  code: string
  message: string
  fields?: Record<string, string>
  /** Set with code `conflicts`. The same save with `override: true` goes through. */
  conflicts?: Conflict[]
}

export type Outcome<Value> = { ok: true; value: Value } | { ok: false; refusal: Refusal }

export const done = <Value>(value: Value): Outcome<Value> => ({ ok: true, value })
export const refused = (status: Refusal['status'], code: string, message: string, field?: string): Outcome<never> => ({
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

interface NearbyScope {
  exceptId?: string
  /** For a check whose answer staff see, which must not reveal a shift on a draft week. */
  publishedOnly?: boolean
}

/** Every shift of one person that could overlap a shift on `date`, at any location. */
function nearbyShifts(db: Database, personId: string, date: IsoDate, { exceptId = '', publishedOnly = false }: NearbyScope = {}) {
  const window = overlapWindow(date)
  return db
    .select()
    .from(shift)
    .where(
      and(
        eq(shift.personId, personId),
        between(shift.date, window.from, window.to),
        ne(shift.id, exceptId),
        publishedOnly ? onPublishedWeek(shift.weekId) : undefined,
      ),
    )
}

function closedMessage(label: string, date: IsoDate): string {
  return `${label}: this location is closed on ${formatDate(date, 'full', 'en-US')}. Pick another day.`
}

/**
 * What the batch of a save reads to check one person's shift: their shifts
 * around that day at any location, their availability, and their approved
 * time off around that day.
 */
function conflictQueries(db: Database, personId: string, date: IsoDate, scope: NearbyScope = {}) {
  const window = overlapWindow(date)
  return [nearbyShifts(db, personId, date, scope), availabilityOf(db, [personId]), approvedTimeOffBetween(db, window.from, window.to, [personId])] as const
}

/**
 * The refusal for a save that has conflicts and no override, or null to let
 * it through. A conflict is a warning: the same save with `override: true`
 * is stored, and the audit record says what was saved over.
 */
function unlessOverridden(conflicts: Conflict[], override: boolean, name: string): Outcome<never> | null {
  if (conflicts.length === 0 || override) return null
  const message = conflicts.map((conflict) => conflictReason(conflict, name, 'en-US')).join(' ')
  return { ok: false, refusal: { status: 409, code: 'conflicts', message, conflicts } }
}

const kindsOf = (conflicts: Conflict[]) => [...new Set(conflicts.map((conflict) => conflict.kind))]

/**
 * What would stand in the way of `personId` working the shift: their other
 * published shifts around it, their availability and their approved time
 * off. Staff see the answer, so shifts on draft weeks do not count.
 */
export async function conflictsIfWorkedBy(db: Database, subject: ShiftTimes & { id: string }, personId: string): Promise<Conflict[]> {
  const [nearby, rules, timeOff] = await db.batch([...conflictQueries(db, personId, subject.date, { exceptId: subject.id, publishedOnly: true })])
  return findConflicts([{ ...subject, personId }], { shifts: nearby, rules, timeOff })
}

/**
 * A change to another record that must land with a shift update or not at
 * all, such as approving the trade that moves the shift. `requires` joins
 * the update's condition, so the shift changes only while it holds. `after`
 * follows in the same batch, and each statement in it names its own
 * condition, because a statement between the two may change rows of its own.
 */
export interface LinkedChange {
  requires: SQL
  after: Statement[]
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
  const [places, people, days, weeks, nearby, rules, timeOff] = await db.batch([
    db.select({ id: location.id, archivedAt: location.archivedAt }).from(location).where(eq(location.id, input.locationId)),
    personOf(db, input.personId),
    specialDaysOn(db, input.locationId, input.date),
    db.select({ state: scheduleWeek.state }).from(scheduleWeek).where(eq(scheduleWeek.id, week.weekId)),
    ...conflictQueries(db, input.personId, input.date),
  ])
  if (!places[0] || places[0].archivedAt) return refused(400, 'invalid', 'Choose a location from the list.', 'locationId')
  const who = people[0]
  if (!who || who.state === 'removed') return refused(400, 'invalid', 'Choose someone who is on the team.', 'personId')
  const special = specialDayFor(input.date, input.locationId, days)
  if (special && isClosure(special)) return refused(409, 'closed', closedMessage(special.label, input.date), 'date')

  const row = {
    id: crypto.randomUUID(),
    weekId: week.weekId,
    personId: input.personId,
    date: input.date,
    starts: input.starts,
    ends: input.ends,
    note: input.note,
  }
  const conflicts = findConflicts([row], { shifts: nearby, rules, timeOff })
  const held = unlessOverridden(conflicts, input.override, who.displayName)
  if (held) return held

  const change: ScheduleChange = { kind: 'shift_created', week, published: weeks[0]?.state === 'published', shift: row, overrode: kindsOf(conflicts) }
  await commit(db, actor, [{ statements: [db.insert(shift).values(row)], change }], [ensureWeek(db, week)])
  const { weekId: _weekId, ...created } = row
  return done({ ...created, version: 1 })
}

/** A shift as stored, with the week it belongs to. */
export interface ShiftInWeek {
  before: ShiftRow
  week: WeekRef
  published: boolean
}

async function shiftWithWeek(db: Database, id: string): Promise<ShiftInWeek | null> {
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

export async function updateShift(
  db: Database,
  actor: Actor,
  id: string,
  input: ShiftUpdateInput,
  linked?: LinkedChange,
): Promise<Outcome<ShiftSummary>> {
  const found = await shiftWithWeek(db, id)
  return found ? updateShiftAsRead(db, actor, found, input, linked) : GONE
}

/**
 * `updateShift` for a caller that has just read the shift and its week in a
 * query of its own, which saves that read. The update still names the
 * version it expects, so a read that is out of date changes nothing.
 */
export async function updateShiftAsRead(
  db: Database,
  actor: Actor,
  found: ShiftInWeek,
  input: ShiftUpdateInput,
  linked?: LinkedChange,
): Promise<Outcome<ShiftSummary>> {
  const { before, week, published } = found
  const id = before.id
  if (before.version !== input.version) return STALE

  const offset = daysBetween(week.weekStart, input.date)
  if (offset < 0 || offset > 6) return refused(400, 'invalid', 'Pick a day in the same week.', 'date')

  const [people, days, nearby, rules, timeOff] = await db.batch([
    personOf(db, input.personId),
    specialDaysOn(db, week.locationId, input.date),
    ...conflictQueries(db, input.personId, input.date, { exceptId: id }),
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

  const fields = { personId: input.personId, date: input.date, starts: input.starts, ends: input.ends, note: input.note }
  const conflicts = findConflicts([{ id, ...fields }], { shifts: nearby, rules, timeOff })
  const held = unlessOverridden(conflicts, input.override, who.displayName)
  if (held) return held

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
                linked?.requires,
              ),
            ),
        ]
  const [updated] = await commit(
    db,
    actor,
    [
      {
        statements: [
          ...moveTasks,
          db
            .update(shift)
            .set({ ...fields, version: sql`${shift.version} + 1`, updatedAt: new Date().toISOString() })
            .where(and(eq(shift.id, id), eq(shift.version, input.version), linked?.requires))
            .returning(),
        ],
        change: { kind: 'shift_updated', week, published, before, shift: { id, ...fields }, overrode: kindsOf(conflicts) },
        conditional: true,
      },
    ],
    [],
    linked?.after,
  )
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

const D1_MAX_BOUND_VALUES = 100

/**
 * The values a copy binds for each shift, in the order `shift` declares its
 * first columns. The columns after them take the expressions in `insertCopies`.
 * Adding a column to `shift` means adding it here or there, and this count
 * keeps every statement under D1's limit either way.
 */
const COPIED_KEYS = ['id', 'weekId', 'personId', 'date', 'starts', 'ends', 'note'] as const satisfies ReadonlyArray<keyof ShiftRow>
type CopiedRow = Pick<ShiftRow, (typeof COPIED_KEYS)[number]>
/** The first insert of a copy also binds the week's id twice, in the guard that keeps it to an empty draft week. */
const GUARD_VALUES = 2
const ROWS_PER_INSERT = Math.floor((D1_MAX_BOUND_VALUES - GUARD_VALUES) / COPIED_KEYS.length)

function insertCopies(db: Database, rows: CopiedRow[], guard: SQL) {
  const tuples = rows.map((row) => sql`(${sql.join(COPIED_KEYS.map((key) => sql`${row[key]}`), sql`, `)})`)
  const now = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  return db
    .insert(shift)
    .select(sql`SELECT copies.*, 1, ${now}, ${now} FROM (VALUES ${sql.join(tuples, sql`, `)}) AS copies WHERE ${guard}`)
    .returning({ id: shift.id })
}

const NOT_EMPTY = refused(409, 'not_empty', 'This week already has shifts. Copying only fills an empty week.')
const ALREADY_PUBLISHED = refused(409, 'published', 'This week is already published. Add shifts to it one at a time.')

/**
 * Copies the week before into an empty draft week, each shift to the same
 * weekday. A shift is left out when its day is now a closure or its person
 * has left the team. A shift that now conflicts with time off, availability
 * or another shift is copied all the same and counted in `flagged`: the week
 * is a draft, the week view marks each one, and the manager decides.
 */
export async function copyWeek(db: Database, actor: Actor, business: WeekSettings, input: WeekRefInput): Promise<Outcome<WeekCopied>> {
  const found = await weekOf(db, business, input)
  if (!found.ok) return found
  const { week, row: target } = found.value
  if (target?.state === 'published') return ALREADY_PUBLISHED
  const from = addDays(week.weekStart, -7)
  const weekEnd = addDays(week.weekStart, 6)
  const around = { from: addDays(week.weekStart, -1), to: addDays(weekEnd, 1) }
  const [source, existing, people, days, nearby, rules, timeOff] = await db.batch([
    db.select().from(shift).where(eq(shift.weekId, weekIdOf(week.locationId, from))),
    db.select({ id: shift.id }).from(shift).where(eq(shift.weekId, week.weekId)).limit(1),
    db.select({ id: person.id, state: person.state }).from(person),
    specialDaysOn(db, week.locationId, week.weekStart, weekEnd),
    db.select().from(shift).where(between(shift.date, around.from, around.to)),
    availabilityOf(db),
    approvedTimeOffBetween(db, around.from, around.to),
  ])
  if (existing.length > 0) return NOT_EMPTY
  if (source.length === 0) return refused(409, 'nothing_to_copy', 'Last week has no shifts to copy.')

  const onTeam = new Set(people.filter((member) => member.state !== 'removed').map((member) => member.id))
  const rows: CopiedRow[] = source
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
      return onTeam.has(copy.personId) && !(special && isClosure(special))
    })
  const conflicts = findConflicts(rows, { shifts: [...nearby, ...rows], rules, timeOff })
  const result: WeekCopied = {
    copied: rows.length,
    skipped: source.length - rows.length,
    flagged: new Set(conflicts.map((conflict) => conflict.shiftId)).size,
  }
  if (rows.length === 0) return done(result)

  // Two managers copying at once, or a copy racing a publish, read the same empty draft above.
  // The first insert checks again inside the batch, and each later one follows it.
  const emptyDraft = sql`NOT EXISTS (SELECT 1 FROM shift WHERE week_id = ${week.weekId})
    AND EXISTS (SELECT 1 FROM schedule_week WHERE id = ${week.weekId} AND state = 'draft')`
  const inserts: Statement[] = []
  for (let index = 0; index < rows.length; index += ROWS_PER_INSERT) {
    inserts.push(insertCopies(db, rows.slice(index, index + ROWS_PER_INSERT), index === 0 ? emptyDraft : sql`changes() > 0`))
  }
  const [inserted] = await commit(
    db,
    actor,
    [{ statements: inserts, change: { kind: 'week_copied', week, from, ...result }, conditional: true }],
    [ensureWeek(db, week)],
  )
  if (inserted?.length) return done(result)
  const now = await db.select({ state: scheduleWeek.state }).from(scheduleWeek).where(eq(scheduleWeek.id, week.weekId)).get()
  return now?.state === 'published' ? ALREADY_PUBLISHED : NOT_EMPTY
}

/** One shift an import adds, with the week it belongs to. */
export interface ImportedShift {
  id: string
  weekId: string
  personId: string
  date: IsoDate
  starts: number
  ends: number
  note: string | null
}

/** A week an import needs that has no row yet. A week that is over is made published, so its hours count; any other starts as a draft. */
export interface ImportedWeek {
  id: string
  locationId: string
  weekStart: IsoDate
  over: boolean
}

export interface ImportWrite {
  shifts: ImportedShift[]
  weeks: ImportedWeek[]
  /** The business's today. Only shifts from today on, in a published week, are queued for calendars. */
  today: IsoDate
  flagged: number
  overrode: ConflictKind[]
}

const field = (name: string) => sql.raw(`json_extract(value, '$.${name}')`)

/**
 * Adds imported shifts in one batch with one audit record. A shift is keyed
 * by person, date and start: the insert skips any row whose key is already
 * stored, so importing a file twice, or retrying part of one, adds nothing.
 * Weeks are made first and never change state if they already exist. Each
 * statement binds one JSON value, whatever the number of rows.
 */
export async function importShifts(db: Database, actor: Actor, write: ImportWrite): Promise<string[]> {
  if (write.shifts.length === 0) return []
  const stamp = new Date().toISOString()
  const weeks = write.weeks.map((week) => {
    const state = week.over ? (nextWeekState('draft', 'publish') ?? 'draft') : 'draft'
    const published = state === 'published'
    return { ...week, state, publishedAt: published ? stamp : null, publishedBy: published ? actor.personId : null }
  })
  const now = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  const makeWeeks = db
    .insert(scheduleWeek)
    .select(
      sql`SELECT ${field('id')}, ${field('locationId')}, ${field('weekStart')}, ${field('state')}, ${field('publishedAt')}, ${field('publishedBy')}, ${now}, ${now}
        FROM json_each(${JSON.stringify(weeks)}) WHERE true`,
    )
    .onConflictDoNothing()
  const insert = db
    .insert(shift)
    .select(
      sql`SELECT rows.*, 1, ${now}, ${now} FROM (
          SELECT ${field('id')} AS id, ${field('weekId')} AS week_id, ${field('personId')} AS person_id, ${field('date')} AS date,
            ${field('starts')} AS starts, ${field('ends')} AS ends, ${field('note')} AS note
          FROM json_each(${JSON.stringify(write.shifts)})) AS rows
        WHERE NOT EXISTS (SELECT 1 FROM shift AS stored WHERE stored.person_id = rows.person_id AND stored.date = rows.date AND stored.starts = rows.starts)`,
    )
    .returning({ id: shift.id })
  const dates = write.shifts.map((row) => row.date).toSorted()
  const change: ScheduleChange = {
    kind: 'shifts_imported',
    ids: write.shifts.map((row) => row.id),
    today: write.today,
    rows: write.shifts.length,
    flagged: write.flagged,
    overrode: write.overrode,
    weeksPublished: weeks.filter((week) => week.state === 'published').length,
    first: dates[0] ?? write.today,
    last: dates.at(-1) ?? write.today,
  }
  const [inserted] = await commit(db, actor, [{ statements: [insert], change, conditional: true }], weeks.length > 0 ? [makeWeeks] : [])
  return (inserted as Array<{ id: string }> | undefined)?.map((row) => row.id) ?? []
}
