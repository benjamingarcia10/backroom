/**
 * Reads one part of an imported schedule file against the app: which rows
 * become shifts, which are there already, which cannot be read and which
 * wait for the owner to match a name. The preview and the import run the
 * same plan, so what the owner confirmed is what lands. Every row is read
 * again here from the cells the page sent; nothing the page worked out is
 * trusted.
 */
import { sql } from 'drizzle-orm'
import type { ImportLanding, ImportPreviewResponse, ImportRowResult, ImportWeekState } from '../../shared/api.ts'
import { findConflicts, type ConflictKind, type ConflictShift } from '../../shared/conflicts.ts'
import { readRow, type ImportChunkInput } from '../../shared/importFormat.ts'
import { isClosure, overlapWindow, specialDayFor, weekIdOf } from '../../shared/schedule.ts'
import { addDays, formatDate, weekStartOf, type IsoDate } from '../../shared/time.ts'
import type { Database } from '../db/client.ts'
import { calendarAccount, location, person, scheduleWeek, shift, specialDay } from '../db/schema.ts'
import { approvedTimeOffBetween, availabilityOf } from '../schedule/read.ts'
import { done, refused, type ImportedShift, type ImportedWeek, type Outcome } from '../schedule/shifts.ts'
import { matcher } from './people.ts'

export interface ImportPlan {
  preview: ImportPreviewResponse
  shifts: ImportedShift[]
  weeks: ImportedWeek[]
  /** The shifts that meet another shift, time off or availability. They are imported all the same. */
  flagged: Set<string>
  overrode: ConflictKind[]
  /** What staff see of each planned shift, by its id. */
  lands: Map<string, ImportLanding>
}

interface Candidate {
  line: number
  date: IsoDate
  personId: string
  personName: string
  locationId: string
  starts: number
  ends: number
  note: string | null
}

const json = (value: unknown) => JSON.stringify(value)

export async function planImport(db: Database, business: { weekStart: number }, input: ImportChunkInput, today: IsoDate): Promise<Outcome<ImportPlan>> {
  const [people, places, accounts] = await db.batch([
    db.select({ id: person.id, name: person.displayName, email: person.email, state: person.state }).from(person),
    db.select({ id: location.id, name: location.name, archivedAt: location.archivedAt }).from(location),
    db.select({ id: calendarAccount.id }).from(calendarAccount).limit(1),
  ])
  if (input.options.locationId !== null && !places.some((place) => place.id === input.options.locationId)) {
    return refused(400, 'invalid', 'That location is not in Backroom. Reload the page and choose one of your locations.', 'locationId')
  }
  const personMatch = matcher(people, input.choices.people)
  const locationMatch = matcher(places, input.choices.locations)
  const onlyPlace = places.filter((place) => !place.archivedAt)
  const fallback = input.options.locationId ?? (onlyPlace.length === 1 ? (onlyPlace[0]?.id ?? null) : null)

  const results = new Map<number, ImportRowResult>()
  const candidates: Candidate[] = []
  for (const { line, cells } of input.rows) {
    const read = readRow(cells, input.mapping, input.options)
    if (!read.ok) {
      results.set(line, { line, status: 'unreadable', problems: read.problems })
      continue
    }
    const { row } = read
    const who = personMatch.match(row.person)
    const where = row.location === null ? null : locationMatch.match(row.location)
    const locationId = where ? where.id : fallback
    if (who.how === 'skipped' || where?.how === 'skipped') {
      results.set(line, { line, status: 'skipped', reason: 'You chose to skip this name.' })
      continue
    }
    if (!who.id || !locationId) {
      results.set(line, {
        line,
        status: 'unmatched',
        person: who.id ? null : row.person,
        location: locationId ? null : (row.location ?? ''),
      })
      continue
    }
    candidates.push({ line, date: row.date, personId: who.id, personName: row.person, locationId, starts: row.starts, ends: row.ends, note: row.note })
  }

  const personIds = [...new Set(candidates.map((row) => row.personId))]
  const dates = [...new Set(candidates.map((row) => row.date))]
  const weekIds = [...new Set(candidates.map((row) => weekIdOf(row.locationId, weekStartOf(row.date, business.weekStart))))]
  const around = candidates.flatMap((row) => {
    const window = overlapWindow(row.date)
    return [window.from, row.date, window.to].map((date) => [row.personId, date])
  })
  const sorted = dates.toSorted()
  const [nearby, weeks, closures, timeOff, rules] =
    candidates.length === 0
      ? [[], [], [], [], []]
      : await db.batch([
          db
            .select()
            .from(shift)
            .where(sql`(${shift.personId}, ${shift.date}) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${json(around)}))`),
          db
            .select({ id: scheduleWeek.id, state: scheduleWeek.state })
            .from(scheduleWeek)
            .where(sql`${scheduleWeek.id} IN (SELECT value FROM json_each(${json(weekIds)}))`),
          db.select().from(specialDay).where(sql`${specialDay.date} IN (SELECT value FROM json_each(${json(dates)}))`),
          approvedTimeOffBetween(db, addDays(sorted[0] ?? today, -1), addDays(sorted.at(-1) ?? today, 1), personIds),
          availabilityOf(db, personIds),
        ])

  const peopleById = new Map(people.map((entry) => [entry.id, entry]))
  const placesById = new Map(places.map((entry) => [entry.id, entry]))
  const weekState = new Map(weeks.map((week) => [week.id, week.state]))
  const stored = new Set(nearby.map((row) => `${row.personId}|${row.date}|${row.starts}`))
  const firstLine = new Map<string, number>()
  const creating: Array<Candidate & { id: string; weekId: string; weekStart: IsoDate; week: ImportWeekState }> = []
  const newWeeks = new Map<string, ImportedWeek>()

  for (const row of candidates) {
    const upcoming = row.date >= today
    const member = peopleById.get(row.personId)
    const place = placesById.get(row.locationId)
    if (upcoming && member?.state === 'removed') {
      results.set(row.line, { line: row.line, status: 'skipped', reason: `${member.name} has left the team, so only their past shifts are imported.` })
      continue
    }
    if (upcoming && place?.archivedAt) {
      results.set(row.line, { line: row.line, status: 'skipped', reason: `${place.name} is archived, so only its past shifts are imported.` })
      continue
    }
    const special = specialDayFor(row.date, row.locationId, closures)
    if (special && isClosure(special)) {
      results.set(row.line, {
        line: row.line,
        status: 'skipped',
        reason: `${place?.name ?? 'This location'} is closed on ${formatDate(row.date, 'full', 'en-US')} (${special.label}).`,
      })
      continue
    }
    const key = `${row.personId}|${row.date}|${row.starts}`
    const repeatOf = firstLine.get(key)
    if (stored.has(key) || repeatOf !== undefined) {
      results.set(row.line, { line: row.line, status: 'exists', repeatOf: repeatOf ?? null })
      continue
    }
    firstLine.set(key, row.line)
    const weekStart = weekStartOf(row.date, business.weekStart)
    const weekId = weekIdOf(row.locationId, weekStart)
    const over = addDays(weekStart, 6) < today
    const existing = weekState.get(weekId)
    if (!existing && !newWeeks.has(weekId)) newWeeks.set(weekId, { id: weekId, locationId: row.locationId, weekStart, over })
    creating.push({ ...row, id: crypto.randomUUID(), weekId, weekStart, week: existing ?? (over ? 'published' : 'draft') })
  }

  const subjects: ConflictShift[] = creating.map((row) => ({ id: row.id, personId: row.personId, date: row.date, starts: row.starts, ends: row.ends }))
  const others = [...nearby, ...subjects]
  const conflicts = [
    ...findConflicts(
      subjects.filter((row) => row.date < today),
      { shifts: others, rules: [], timeOff },
    ),
    // Availability describes the weeks ahead, so only an upcoming shift is held to it.
    ...findConflicts(
      subjects.filter((row) => row.date >= today),
      { shifts: others, rules, timeOff },
    ),
  ]
  const kindsOf = new Map<string, Set<ConflictKind>>()
  for (const conflict of conflicts) {
    const kinds = kindsOf.get(conflict.shiftId) ?? new Set()
    kinds.add(conflict.kind)
    kindsOf.set(conflict.shiftId, kinds)
  }

  const calendarConnected = accounts.length > 0
  const lands = new Map<string, ImportLanding>()
  for (const row of creating) {
    const where: ImportLanding = row.week === 'draft' ? 'draft' : row.date >= today ? 'visible' : 'history'
    lands.set(row.id, where)
    results.set(row.line, {
      line: row.line,
      status: 'create',
      date: row.date,
      personId: row.personId,
      locationId: row.locationId,
      starts: row.starts,
      ends: row.ends,
      week: row.week,
      lands: where,
      conflicts: [...(kindsOf.get(row.id) ?? [])],
      toCalendar: calendarConnected && row.week === 'published' && row.date >= today,
    })
  }

  return done({
    preview: {
      rows: input.rows.map(({ line }) => results.get(line)).filter((row) => row !== undefined),
      people: personMatch.all(),
      locations: locationMatch.all(),
    },
    shifts: creating.map(({ id, weekId, personId, date, starts, ends, note }) => ({ id, weekId, personId, date, starts, ends, note })),
    weeks: [...newWeeks.values()],
    flagged: new Set(kindsOf.keys()),
    overrode: [...new Set(conflicts.map((conflict) => conflict.kind))],
    lands,
  })
}
