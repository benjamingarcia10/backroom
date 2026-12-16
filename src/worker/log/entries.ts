import { and, asc, between, eq, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import type { LogDayResponse, LogDayRow, LogEntryView, LogTodayResponse, LogTrendResponse } from '../../shared/api.ts'
import { canEditLogOf, mayWorkOn, WORK_GRACE_MINUTES, workingDate } from '../../shared/domain.ts'
import { MAX_LOG_TIMES, parseLogValue, REQUIRED_VALUE, TIMES_ONE_AT_A_TIME } from '../../shared/log.ts'
import type { LogEntryInput, LogStampInput } from '../../shared/schemas.ts'
import { addDays, formatDuration, todayIn, type IsoDate } from '../../shared/time.ts'
import { auditIfChanged } from '../audit.ts'
import type { Actor } from '../auth/acting.ts'
import type { Database } from '../db/client.ts'
import { location, logEntry, logField, person, scheduleWeek, shift } from '../db/schema.ts'
import { done, mayWork, refused, type Clock, type Outcome } from '../tasks/outcome.ts'
import { fieldsQuery, fieldView } from './fields.ts'

const NOT_ON_SHIFT = refused(
  403,
  'not_on_shift',
  `Only people on shift here that day can fill in its log, until ${formatDuration(WORK_GRACE_MINUTES)} after their shift ends. A manager can fill it in for any day from their own phone or computer.`,
)
const NOT_YOURS = refused(403, 'not_yours', 'You can only fill in your own log. A manager can correct someone else’s.')
const ARCHIVED = refused(409, 'archived', 'This field was archived, so it takes no new entries. Reload to see the current fields.')
/** A phone's clock may run a little ahead of the server's. */
const CLOCK_SKEW_MS = 10 * 60_000

const updater = alias(person, 'updater')
const owner = alias(person, 'owner')

/** Entries with the name of whoever last changed them. Each column has its own name, because batched rows are keyed by name. */
function entriesQuery(db: Database, where: SQL | undefined) {
  return db
    .select({
      fieldId: logEntry.fieldId,
      personId: logEntry.personId,
      personName: sql<string>`${owner.displayName}`.as('owner_name'),
      locationId: logEntry.locationId,
      date: logEntry.date,
      value: logEntry.value,
      updatedAt: logEntry.updatedAt,
      updatedBy: logEntry.updatedBy,
      updaterName: sql<string | null>`${updater.displayName}`.as('updater_name'),
    })
    .from(logEntry)
    .innerJoin(owner, eq(owner.id, logEntry.personId))
    .leftJoin(updater, eq(updater.id, logEntry.updatedBy))
    .where(where)
}

type EntryRow = Awaited<ReturnType<typeof entriesQuery>>[number]

function entryView(row: EntryRow): LogEntryView {
  return {
    fieldId: row.fieldId,
    personId: row.personId,
    locationId: row.locationId,
    date: row.date,
    value: row.value,
    updatedAt: row.updatedAt,
    updatedByName: row.updatedBy && row.updatedBy !== row.personId ? row.updaterName : null,
  }
}

/** Published shifts in a date range, with where they are. */
function publishedShifts(db: Database, from: IsoDate, to: IsoDate, personId?: string) {
  return db
    .select({
      id: shift.id,
      personId: shift.personId,
      personName: person.displayName,
      date: shift.date,
      starts: shift.starts,
      ends: shift.ends,
      locationId: scheduleWeek.locationId,
      locationName: location.name,
    })
    .from(shift)
    .innerJoin(scheduleWeek, eq(scheduleWeek.id, shift.weekId))
    .innerJoin(location, eq(location.id, scheduleWeek.locationId))
    .innerJoin(person, eq(person.id, shift.personId))
    .where(and(between(shift.date, from, to), eq(scheduleWeek.state, 'published'), personId ? eq(shift.personId, personId) : undefined))
    .orderBy(asc(shift.starts), asc(person.displayName))
}

/**
 * The log for the person on Today: the active fields, where they work on the
 * day Today shows, and what they have filled in. It only reads. On a shared
 * device it shows only the device's own location, the one place it may write.
 */
export async function loadLogToday(db: Database, actor: Actor, timeZone: string, now = new Date()): Promise<LogTodayResponse> {
  const today = todayIn(timeZone, now)
  const yesterday = addDays(today, -1)
  const [fields, shifts, entries] = await db.batch([
    fieldsQuery(db, true),
    publishedShifts(db, yesterday, today, actor.personId),
    entriesQuery(db, and(eq(logEntry.personId, actor.personId), between(logEntry.date, yesterday, today))),
  ])
  const date = workingDate(
    actor.role,
    shifts.filter((row) => row.date === yesterday),
    now,
    timeZone,
  )
  const atDevice = (row: { locationId: string }) => !actor.device || row.locationId === actor.device.locationId
  const working = shifts.filter((row) => row.date === date && atDevice(row))
  const placeIds = [...new Set(working.map((row) => row.locationId))]
  return {
    date,
    today,
    fields: fields.map(fieldView),
    places: placeIds.map((locationId) => {
      const here = working.filter((row) => row.locationId === locationId)
      return {
        locationId,
        name: here[0]?.locationName ?? '',
        canWrite: mayWorkOn({ role: actor.role, shiftsThere: here }, date, now, timeZone),
        shifts: here.map(({ starts, ends }) => ({ starts, ends })),
      }
    }),
    entries: entries.filter((row) => row.date === date && atDevice(row)).map(entryView),
  }
}

const firstStart = (row: LogDayRow) => row.shifts[0]?.starts ?? Number.POSITIVE_INFINITY

/** One day's log for a manager: a row per person and location, from the schedule and from what was logged. */
export async function loadLogDay(db: Database, date: IsoDate): Promise<LogDayResponse> {
  const [fields, shifts, entries, places] = await db.batch([
    fieldsQuery(db),
    publishedShifts(db, date, date),
    entriesQuery(db, eq(logEntry.date, date)),
    db.select({ id: location.id, name: location.name }).from(location),
  ])
  const rows = new Map<string, LogDayRow>()
  const rowFor = (personId: string, personName: string, locationId: string) => {
    const key = `${personId}|${locationId}`
    let row = rows.get(key)
    if (!row) {
      const locationName = places.find((place) => place.id === locationId)?.name ?? ''
      row = { personId, personName, locationId, locationName, shifts: [], entries: [] }
      rows.set(key, row)
    }
    return row
  }
  for (const row of shifts) rowFor(row.personId, row.personName, row.locationId).shifts.push({ id: row.id, starts: row.starts, ends: row.ends })
  for (const row of entries) rowFor(row.personId, row.personName, row.locationId).entries.push(entryView(row))

  const logged = new Set(entries.map((row) => row.fieldId))
  return {
    date,
    fields: fields.filter((field) => field.archivedAt === null || logged.has(field.id)).map(fieldView),
    rows: [...rows.values()].toSorted((a, b) => firstStart(a) - firstStart(b) || a.personName.localeCompare(b.personName) || a.locationName.localeCompare(b.locationName)),
  }
}

/** A number field's daily totals over a range. The read walks `log_entry_key_idx` by field and date. */
export async function loadTrend(db: Database, query: { fieldId: string; from: IsoDate; to: IsoDate }): Promise<Outcome<LogTrendResponse>> {
  const [[field], points] = await db.batch([
    db.select().from(logField).where(eq(logField.id, query.fieldId)),
    db
      .select({ date: logEntry.date, total: sql<number>`total(cast(${logEntry.value} AS REAL))`, entries: sql<number>`count(*)` })
      .from(logEntry)
      .where(and(eq(logEntry.fieldId, query.fieldId), between(logEntry.date, query.from, query.to)))
      .groupBy(logEntry.date)
      .orderBy(asc(logEntry.date)),
  ])
  if (!field) return refused(404, 'not_found', 'That field no longer exists.')
  if (field.kind !== 'number') return refused(400, 'invalid', 'Only a number field has a trend.', 'fieldId')
  return done({ field: fieldView(field), from: query.from, to: query.to, points })
}

interface Place {
  fieldId: string
  locationId: string
  date: IsoDate
  personId?: string | undefined
}

/**
 * The checks every write shares: the field, the place and the person exist,
 * the actor may write this person's log, and may work there that day by `mayWorkOn`.
 */
async function writable(db: Database, actor: Actor, clock: Clock, place: Place) {
  const personId = place.personId ?? actor.personId
  const [[field], [where], [who]] = await db.batch([
    db.select().from(logField).where(eq(logField.id, place.fieldId)),
    db.select({ id: location.id }).from(location).where(eq(location.id, place.locationId)),
    db.select({ id: person.id }).from(person).where(eq(person.id, personId)),
  ])
  if (!field) return refused(404, 'not_found', 'That field no longer exists. Reload to see the current fields.')
  if (!where) return refused(404, 'not_found', 'That location no longer exists.')
  if (!who) return refused(404, 'not_found', 'That person no longer exists.')
  if (!canEditLogOf(actor, personId)) return NOT_YOURS
  if (field.archivedAt !== null) return ARCHIVED
  if (!(await mayWork(db, actor, place, clock))) return NOT_ON_SHIFT
  const key = and(eq(logEntry.fieldId, field.id), eq(logEntry.date, place.date), eq(logEntry.personId, personId), eq(logEntry.locationId, place.locationId))
  return done({ field, personId, key: key as SQL })
}

const target = [logEntry.fieldId, logEntry.date, logEntry.personId, logEntry.locationId]

async function readBack(db: Database, key: SQL) {
  const [row] = await entriesQuery(db, key)
  return row ? entryView(row) : null
}

/** Saves one field's value. The same value again writes nothing, and an empty one clears the entry. */
export async function saveEntry(db: Database, actor: Actor, clock: Clock, input: LogEntryInput): Promise<Outcome<LogEntryView | null>> {
  const allowed = await writable(db, actor, clock, input)
  if (!allowed.ok) return allowed
  const { field, personId, key } = allowed.value
  // A list sent whole would undo a tap or a removal that landed after the sender read it.
  if (field.kind === 'times') return refused(400, 'invalid', TIMES_ONE_AT_A_TIME, 'value')
  const parsed = parseLogValue(field, input.value)
  if (!parsed.ok) return refused(400, 'invalid', parsed.message, 'value')

  const detail = { field: field.label, date: input.date, personId, locationId: input.locationId, value: parsed.value }
  const entity = { entity: 'log_entry', entityId: field.id }
  if (parsed.value === null) {
    await db.batch([db.delete(logEntry).where(key), auditIfChanged(db, actor, { action: 'log_entry.cleared', ...entity, detail })])
    return done(null)
  }
  await db.batch([
    db
      .insert(logEntry)
      .values({ id: crypto.randomUUID(), fieldId: field.id, date: input.date, personId, locationId: input.locationId, value: parsed.value, updatedBy: actor.personId, updatedAt: clock.now.toISOString() })
      .onConflictDoUpdate({
        target,
        set: { value: sql`excluded.value`, updatedBy: sql`excluded.updated_by`, updatedAt: sql`excluded.updated_at` },
        setWhere: sql`log_entry.value IS NOT excluded.value`,
      }),
    auditIfChanged(db, actor, { action: 'log_entry.saved', ...entity, detail }),
  ])
  return done(await readBack(db, key))
}

/**
 * Adds one moment to a times field, merged into the stored list inside the
 * statement, so two taps that arrive together both land. A moment already
 * there writes nothing, and the cap on the list is checked in the same statement.
 */
export async function addStamp(db: Database, actor: Actor, clock: Clock, input: LogStampInput): Promise<Outcome<LogEntryView | null>> {
  const allowed = await writable(db, actor, clock, input)
  if (!allowed.ok) return allowed
  const { field, personId, key } = allowed.value
  if (field.kind !== 'times') return refused(400, 'invalid', 'This field does not take times.', 'at')
  const at = new Date(input.at).toISOString()
  if (Date.parse(at) > clock.now.getTime() + CLOCK_SKEW_MS) return refused(400, 'invalid', 'That time has not happened yet.', 'at')
  const on = todayIn(clock.timeZone, new Date(at))
  // A closing shift runs past midnight, so its moments may fall on the next day.
  if (on !== input.date && on !== addDays(input.date, 1)) return refused(400, 'invalid', 'That time is not on this log’s day.', 'at')

  await db.batch([
    db
      .insert(logEntry)
      .values({ id: crypto.randomUUID(), fieldId: field.id, date: input.date, personId, locationId: input.locationId, value: [at], updatedBy: actor.personId, updatedAt: clock.now.toISOString() })
      .onConflictDoUpdate({
        target,
        set: {
          value: sql`(SELECT json_group_array(moment) FROM (SELECT stored.value AS moment FROM json_each(log_entry.value) AS stored UNION SELECT ${at} ORDER BY 1))`,
          updatedBy: sql`excluded.updated_by`,
          updatedAt: sql`excluded.updated_at`,
        },
        setWhere: sql`NOT EXISTS (SELECT 1 FROM json_each(log_entry.value) AS stored WHERE stored.value = ${at}) AND json_array_length(log_entry.value) < ${MAX_LOG_TIMES}`,
      }),
    auditIfChanged(db, actor, { action: 'log_entry.stamped', entity: 'log_entry', entityId: field.id, detail: { field: field.label, date: input.date, personId, at } }),
  ])
  const entry = await readBack(db, key)
  if (!(Array.isArray(entry?.value) && entry.value.includes(at))) return refused(400, 'invalid', `Keep this under ${MAX_LOG_TIMES} times.`, 'at')
  return done(entry)
}

/**
 * Takes one moment off a times field, inside the statement, so a tap that
 * lands at the same time stays. A moment that is not there writes nothing,
 * an emptied list clears the entry, and a required field keeps its last one.
 */
export async function removeStamp(db: Database, actor: Actor, clock: Clock, input: LogStampInput): Promise<Outcome<LogEntryView | null>> {
  const allowed = await writable(db, actor, clock, input)
  if (!allowed.ok) return allowed
  const { field, personId, key } = allowed.value
  if (field.kind !== 'times') return refused(400, 'invalid', 'This field does not take times.', 'at')
  const at = new Date(input.at).toISOString()

  const holds = sql`EXISTS (SELECT 1 FROM json_each(${logEntry.value}) AS stored WHERE stored.value = ${at})`
  const keepsOne = field.required ? sql`json_array_length(${logEntry.value}) > 1` : undefined
  await db.batch([
    db
      .update(logEntry)
      .set({
        value: sql`(SELECT json_group_array(moment) FROM (SELECT stored.value AS moment FROM json_each(log_entry.value) AS stored WHERE stored.value <> ${at} ORDER BY 1))`,
        updatedBy: actor.personId,
        updatedAt: clock.now.toISOString(),
      })
      .where(and(key, holds, keepsOne)),
    auditIfChanged(db, actor, { action: 'log_entry.unstamped', entity: 'log_entry', entityId: field.id, detail: { field: field.label, date: input.date, personId, at } }),
    db.delete(logEntry).where(and(key, sql`json_array_length(${logEntry.value}) = 0`)),
  ])
  const entry = await readBack(db, key)
  if (field.required && Array.isArray(entry?.value) && entry.value.includes(at)) return refused(400, 'invalid', REQUIRED_VALUE, 'at')
  return done(entry)
}
