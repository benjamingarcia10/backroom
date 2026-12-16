/**
 * Time off. `time_off.state` changes only here: `nextTimeOffState` is the
 * state machine, and `requestTimeOff` and `decideTimeOff` are the only writes.
 */
import { and, asc, between, desc, eq, gte, sql } from 'drizzle-orm'
import type { AffectedShift, TeamTimeOff, TeamTimeOffResponse, TimeOffSaved, TimeOffSummary, Viewer } from '../../shared/api.ts'
import { canCancelTimeOff, canDecideTimeOff, roleAtLeast, type TimeOffState } from '../../shared/domain.ts'
import type { TimeOffRequestInput } from '../../shared/schemas.ts'
import { addDays, type IsoDate } from '../../shared/time.ts'
import { auditIfChanged } from '../audit.ts'
import type { Database } from '../db/client.ts'
import { location, person, scheduleWeek, shift, timeOff } from '../db/schema.ts'
import { shiftMeetsTimeOff } from './conflicts.ts'

export type TimeOffEvent = 'approve' | 'decline' | 'cancel'

const transitions: Record<TimeOffState, Partial<Record<TimeOffEvent, TimeOffState>>> = {
  requested: { approve: 'approved', decline: 'declined', cancel: 'cancelled' },
  // Plans change after a yes, so approved days can still be given back.
  approved: { cancel: 'cancelled' },
  declined: {},
  cancelled: {},
}

/** The state a request moves to, or null when the event is not allowed from where it is. */
export function nextTimeOffState(current: TimeOffState, event: TimeOffEvent): TimeOffState | null {
  return transitions[current][event] ?? null
}

export interface TimeOffRefusal {
  status: 400 | 403 | 404 | 409
  code: string
  message: string
  fields?: Record<string, string>
}

export type TimeOffOutcome<Value> = { ok: true; value: Value } | { ok: false; refusal: TimeOffRefusal }

const refused = (status: TimeOffRefusal['status'], code: string, message: string, field?: string): TimeOffOutcome<never> => ({
  ok: false,
  refusal: field ? { status, code, message, fields: { [field]: message } } : { status, code, message },
})

type TimeOffRow = typeof timeOff.$inferSelect

const decider = sql<string | null>`(SELECT display_name FROM person WHERE id = ${timeOff.decidedBy})`.as('decided_by_name')

function summary(row: TimeOffRow, decidedByName: string | null): TimeOffSummary {
  return {
    id: row.id,
    personId: row.personId,
    firstDay: row.firstDay,
    lastDay: row.lastDay,
    note: row.note,
    state: row.state,
    decidedByName,
    decisionNote: row.decisionNote,
    createdAt: row.createdAt,
  }
}

interface PlacedShift extends AffectedShift {
  personId: string
}

/** Every shift that starts from the day before `from` to `to`, with where it is and whether staff can see it. */
function shiftsBetween(db: Database, from: IsoDate, to: IsoDate, personId?: string) {
  return db
    .select({
      id: shift.id,
      personId: shift.personId,
      date: shift.date,
      starts: shift.starts,
      ends: shift.ends,
      locationName: location.name,
      published: sql<boolean>`${scheduleWeek.state} = 'published'`.mapWith(Boolean),
    })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .innerJoin(location, eq(scheduleWeek.locationId, location.id))
    // A shift that starts the evening before can run into the first day off.
    .where(and(between(shift.date, addDays(from, -1), to), personId ? eq(shift.personId, personId) : undefined))
    .orderBy(asc(shift.date), asc(shift.starts))
    .limit(2000)
}

function affected(shifts: PlacedShift[], request: Pick<TimeOffRow, 'personId' | 'firstDay' | 'lastDay'>, draftsToo: boolean): AffectedShift[] {
  return shifts
    .filter((row) => row.personId === request.personId && (draftsToo || row.published) && shiftMeetsTimeOff(row, request))
    .map(({ personId: _personId, ...rest }) => rest)
}

/** The signed-in person's own requests, newest first. */
export async function myTimeOff(db: Database, personId: string): Promise<TimeOffSummary[]> {
  const rows = await db
    .select({ request: timeOff, decidedByName: decider })
    .from(timeOff)
    .where(eq(timeOff.personId, personId))
    .orderBy(desc(timeOff.createdAt))
    .limit(50)
  return rows.map((row) => summary(row.request, row.decidedByName))
}

const LIST_LIMIT = 100

/** What a manager answers and what they have answered: pending requests, oldest first, then approved time off that has not ended. */
export async function teamTimeOff(db: Database, viewer: Viewer, today: IsoDate): Promise<TeamTimeOffResponse> {
  const columns = { request: timeOff, decidedByName: decider, personName: person.displayName, role: person.role }
  const [pending, upcoming] = await db.batch([
    db
      .select(columns)
      .from(timeOff)
      .innerJoin(person, eq(timeOff.personId, person.id))
      .where(eq(timeOff.state, 'requested'))
      .orderBy(asc(timeOff.createdAt))
      .limit(LIST_LIMIT),
    db
      .select(columns)
      .from(timeOff)
      .innerJoin(person, eq(timeOff.personId, person.id))
      .where(and(eq(timeOff.state, 'approved'), gte(timeOff.lastDay, today)))
      .orderBy(asc(timeOff.firstDay))
      .limit(LIST_LIMIT),
  ])
  const all = [...pending, ...upcoming]
  const from = all.map((row) => row.request.firstDay).toSorted()[0]
  const to = all.map((row) => row.request.lastDay).toSorted().at(-1)
  const shifts = from && to ? await shiftsBetween(db, from, to) : []
  const team = (row: (typeof all)[number]): TeamTimeOff => ({
    ...summary(row.request, row.decidedByName),
    personName: row.personName,
    canDecide: canDecideTimeOff(viewer, { personId: row.request.personId, role: row.role }),
    affectedShifts: affected(shifts, row.request, true),
  })
  return { pending: pending.map(team), upcoming: upcoming.map(team) }
}

/** Asks for days off for the signed-in person. Days that overlap a request of theirs that is pending or approved are refused. */
export async function requestTimeOff(db: Database, viewer: Viewer, today: IsoDate, input: TimeOffRequestInput): Promise<TimeOffOutcome<TimeOffSaved>> {
  if (input.lastDay < today) return refused(400, 'invalid', 'Choose days that have not passed yet.', 'lastDay')
  const id = crypto.randomUUID()
  const now = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
  // The check sits inside the insert, so two taps on Send cannot both get through.
  const [inserted] = await db.batch([
    db
      .insert(timeOff)
      .select(
        sql`SELECT ${id}, ${viewer.personId}, ${input.firstDay}, ${input.lastDay}, ${input.note}, 'requested', NULL, NULL, NULL, ${now}, ${now}
          WHERE NOT EXISTS (
            SELECT 1 FROM time_off WHERE person_id = ${viewer.personId} AND state IN ('requested', 'approved')
              AND first_day <= ${input.lastDay} AND last_day >= ${input.firstDay}
          )`,
      )
      .returning(),
    auditIfChanged(db, viewer, {
      action: 'time_off.requested',
      entity: 'time_off',
      entityId: id,
      detail: { firstDay: input.firstDay, lastDay: input.lastDay },
    }),
  ])
  const row = inserted[0]
  if (!row) {
    return refused(409, 'overlap', 'You already have a request that covers some of these days. Cancel it first, or pick other days.', 'firstDay')
  }
  const shifts = await shiftsBetween(db, row.firstDay, row.lastDay, row.personId)
  return { ok: true, value: { request: summary(row, null), affectedShifts: affected(shifts, row, roleAtLeast(viewer.role, 'manager')) } }
}

const ALREADY: Record<TimeOffState, string> = {
  requested: 'This request is still waiting for an answer.',
  approved: 'This request was already approved.',
  declined: 'This request was already declined.',
  cancelled: 'This request was cancelled.',
}

const ACTIONS: Record<TimeOffEvent, `time_off.${string}`> = {
  approve: 'time_off.approved',
  decline: 'time_off.declined',
  cancel: 'time_off.cancelled',
}

/**
 * Approves, declines or cancels a request. A manager answers for staff and an
 * owner for anyone. Who may cancel is `canCancelTimeOff`.
 */
export async function decideTimeOff(
  db: Database,
  viewer: Viewer,
  today: IsoDate,
  id: string,
  event: TimeOffEvent,
  note: string | null = null,
): Promise<TimeOffOutcome<TimeOffSaved>> {
  const found = await db
    .select({ request: timeOff, role: person.role })
    .from(timeOff)
    .innerJoin(person, eq(timeOff.personId, person.id))
    .where(eq(timeOff.id, id))
    .get()
  if (!found) return refused(404, 'not_found', 'That request no longer exists.')
  const { request } = found
  const party = { ...request, role: found.role }
  if (!(event === 'cancel' ? canCancelTimeOff(viewer, party, today) : canDecideTimeOff(viewer, party))) {
    const passed = event === 'cancel' && viewer.personId === request.personId
    return refused(403, 'forbidden', passed ? 'These days have passed. Ask a manager to cancel this time off.' : 'Your role does not allow answering this request.')
  }
  const next = nextTimeOffState(request.state, event)
  if (!next) return refused(409, 'not_allowed', ALREADY[request.state])

  const now = new Date().toISOString()
  const decision = event === 'cancel' ? {} : { decidedBy: viewer.personId, decidedAt: now, decisionNote: note }
  const [updated] = await db.batch([
    db
      .update(timeOff)
      .set({ state: next, updatedAt: now, ...decision })
      // Names the state it read, so two answers at once cannot both land.
      .where(and(eq(timeOff.id, id), eq(timeOff.state, request.state)))
      .returning(),
    auditIfChanged(db, viewer, {
      action: ACTIONS[event],
      entity: 'time_off',
      entityId: id,
      detail: { personId: request.personId, firstDay: request.firstDay, lastDay: request.lastDay, from: request.state },
    }),
  ])
  const row = updated[0]
  if (!row) return refused(409, 'stale', 'Someone else just answered this request. Reload to see the latest.')

  const shifts = next === 'approved' ? await shiftsBetween(db, row.firstDay, row.lastDay, row.personId) : []
  const decidedByName = row.decidedBy === viewer.personId ? viewer.displayName : null
  return { ok: true, value: { request: summary(row, decidedByName), affectedShifts: affected(shifts, row, true) } }
}
