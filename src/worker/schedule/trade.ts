/**
 * Shift trades and cover. `trade.state` changes only here: `nextTradeState`
 * is the state machine, and every write names the state it read inside its
 * statement, so two people answering at once cannot both land. Approving a
 * trade moves the shift through `updateShift`, in the same batch.
 *
 * A trade is for the shift as it was when offered (`trade.shift_version`).
 * An open trade ends by itself once that shift is edited or starts. Reads
 * show it ended at once, and the scheduled job, or the next step anyone
 * takes on the trade, writes the new state.
 */
import { and, asc, eq, gte, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { alias, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { TradeCoworkersResponse, TradeSaved, TradesResponse, TradeView, Viewer } from '../../shared/api.ts'
import { conflictReason, findConflicts, type AvailabilityRule, type ApprovedTimeOff, type Conflict, type ConflictShift } from '../../shared/conflicts.ts'
import { mayActOnTrade, roleAtLeast, TRADE_ACTIONS, type Role, type TradeAction, type TradeState } from '../../shared/domain.ts'
import type { TradeDecisionInput, TradeOfferInput } from '../../shared/schemas.ts'
import { addDays, shiftInstants, todayIn, type IsoDate } from '../../shared/time.ts'
import { auditIfChanged } from '../audit.ts'
import { database, type Database } from '../db/client.ts'
import { availabilityRule, business, location, person, scheduleWeek, shift, timeOff, trade } from '../db/schema.ts'
import { approvedTimeOffBetween, availabilityOf, onPublishedWeek } from './read.ts'
import { conflictsIfWorkedBy, updateShiftAsRead, type Refusal, type ShiftInWeek } from './shifts.ts'

type Statement = BatchItem<'sqlite'>

export type TradeEvent = TradeAction | 'expire' | 'shift_changed'

const transitions: Record<TradeState, Partial<Record<TradeEvent, TradeState>>> = {
  offered: { accept: 'accepted', decline: 'declined', cancel: 'cancelled', expire: 'expired', shift_changed: 'changed' },
  accepted: { approve: 'approved', decline: 'declined', cancel: 'cancelled', expire: 'expired', shift_changed: 'changed' },
  approved: {},
  declined: {},
  cancelled: {},
  expired: {},
  changed: {},
}

/** The state a trade moves to, or null when the event is not allowed from where it is. */
export function nextTradeState(current: TradeState, event: TradeEvent): TradeState | null {
  return transitions[current][event] ?? null
}

const OPEN_STATES: TradeState[] = ['offered', 'accepted']

export type TradeOutcome<Value> = { ok: true; value: Value } | { ok: false; refusal: TradeRefusal }
export interface TradeRefusal extends Omit<Refusal, 'status'> {
  status: Refusal['status'] | 403
}

const refused = (status: TradeRefusal['status'], code: string, message: string, field?: string): TradeOutcome<never> => ({
  ok: false,
  refusal: field ? { status, code, message, fields: { [field]: message } } : { status, code, message },
})

const NOT_FOUND = refused(404, 'not_found', 'That trade no longer exists. Reload to see the latest.')
const FORBIDDEN = refused(403, 'forbidden', 'You cannot do that to this trade.')
const EXPIRED = refused(409, 'expired', 'This shift has already started, so the offer has expired.')
const SHIFT_CHANGED = refused(409, 'stale', 'This shift was changed after it was offered, so the trade has ended. Reload to see the latest.')

const ALREADY: Record<TradeState, string> = {
  offered: 'Nobody has taken this shift yet.',
  accepted: 'Someone has already taken this shift. It is waiting for a manager.',
  approved: 'This trade was already approved.',
  declined: 'This trade was declined.',
  cancelled: 'This offer was cancelled.',
  expired: 'This offer expired when the shift started.',
  changed: 'The shift was changed after it was offered, so this trade ended.',
}

const AUDIT_ACTIONS: Record<TradeEvent, `trade.${string}`> = {
  accept: 'trade.accepted',
  approve: 'trade.approved',
  decline: 'trade.declined',
  cancel: 'trade.cancelled',
  expire: 'trade.expired',
  shift_changed: 'trade.shift_changed',
}

const utcNow = sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
const isoNow = () => new Date().toISOString()

/** True once the shift has started, in the business time zone. An offer cannot be taken after that. */
function hasStarted(row: { date: IsoDate; starts: number; ends: number }, timeZone: string, now: Date): boolean {
  return shiftInstants(row.date, row.starts, row.ends, timeZone).start.getTime() <= now.getTime()
}

/** What decides whether an open trade still stands: the shift's version now, against the one offered. */
interface Standing {
  state: TradeState
  shiftVersion: number
  version: number
  date: IsoDate
  starts: number
  ends: number
}

/** Why an open trade has ended without anyone acting on it, or null while it stands. */
function lapse(row: Standing, timeZone: string, now: Date): 'shift_changed' | 'expire' | null {
  if (!OPEN_STATES.includes(row.state)) return null
  if (row.version !== row.shiftVersion) return 'shift_changed'
  return hasStarted(row, timeZone, now) ? 'expire' : null
}

/** The state to show, which a lapse ends before anything has written it. */
function currentState(row: Standing, timeZone: string, now: Date): TradeState {
  const event = lapse(row, timeZone, now)
  return (event && nextTradeState(row.state, event)) || row.state
}

const nameOf = (column: AnySQLiteColumn) => sql`(SELECT display_name FROM person WHERE id = ${column})`
const roleOf = (column: AnySQLiteColumn) => sql`(SELECT role FROM person WHERE id = ${column})`

/**
 * What every check on a trade reads. A D1 batch keys a row by column name,
 * so every column that could share a name with another has its own alias.
 */
const standingColumns = {
  id: trade.id,
  state: trade.state,
  shiftId: trade.shiftId,
  shiftVersion: trade.shiftVersion,
  fromPersonId: trade.fromPersonId,
  toPersonId: trade.toPersonId,
  takerId: trade.takerId,
  shiftPersonId: sql<string>`${shift.personId}`.as('shift_person_id'),
  date: sql<IsoDate>`${shift.date}`.as('shift_date'),
  starts: sql<number>`${shift.starts}`.as('shift_starts'),
  ends: sql<number>`${shift.ends}`.as('shift_ends'),
  version: sql<number>`${shift.version}`.as('current_version'),
  published: sql<number>`${scheduleWeek.state} = 'published'`.as('week_published'),
  fromRole: sql<Role>`${roleOf(trade.fromPersonId)}`.as('from_role'),
  takerRole: sql<Role | null>`${roleOf(trade.takerId)}`.as('taker_role'),
}

/** One trade with its shift and the people in it, as the lists show it. */
const tradeColumns = {
  ...standingColumns,
  note: trade.note,
  decisionNote: trade.decisionNote,
  updatedAt: trade.updatedAt,
  shiftNote: sql<string | null>`${shift.note}`.as('shift_note'),
  locationId: sql<string>`${scheduleWeek.locationId}`.as('location_id'),
  locationName: sql<string>`${location.name}`.as('location_name'),
  fromName: sql<string>`${nameOf(trade.fromPersonId)}`.as('from_name'),
  toName: sql<string | null>`${nameOf(trade.toPersonId)}`.as('to_name'),
  takerName: sql<string | null>`${nameOf(trade.takerId)}`.as('taker_name'),
  decidedByName: sql<string | null>`${nameOf(trade.decidedBy)}`.as('decided_by_name'),
}

const near = alias(shift, 'near')

/**
 * What `findConflicts` needs to check one person on the row's shift, read
 * in the row's own statement so the read stays as small as the list: their
 * shifts around that day, their availability and their approved time off.
 * A check whose answer staff see counts only shifts on published weeks.
 */
function conflictInputs(personId: SQL, { publishedOnly }: { publishedOnly: boolean }) {
  const from = sql`date(${shift.date}, '-1 day')`
  const to = sql`date(${shift.date}, '+1 day')`
  const published = publishedOnly ? sql`AND ${onPublishedWeek(near.weekId)}` : sql``
  return {
    nearbyShifts: sql<string>`(SELECT json_group_array(json_object('id', ${near.id}, 'personId', ${near.personId}, 'date', ${near.date}, 'starts', ${near.starts}, 'ends', ${near.ends}))
      FROM ${shift} ${near} WHERE ${near.personId} = ${personId} AND ${near.date} BETWEEN ${from} AND ${to} ${published})`.as('nearby_shifts'),
    availability: sql<string>`(SELECT json_group_array(json_object('personId', ${availabilityRule.personId}, 'weekday', ${availabilityRule.weekday}, 'kind', ${availabilityRule.kind}, 'starts', ${availabilityRule.starts}, 'ends', ${availabilityRule.ends}))
      FROM ${availabilityRule} WHERE ${availabilityRule.personId} = ${personId})`.as('availability'),
    timeOff: sql<string>`(SELECT json_group_array(json_object('id', ${timeOff.id}, 'personId', ${timeOff.personId}, 'firstDay', ${timeOff.firstDay}, 'lastDay', ${timeOff.lastDay}))
      FROM ${timeOff} WHERE ${timeOff.personId} = ${personId} AND ${timeOff.state} = 'approved' AND ${timeOff.firstDay} <= ${to} AND ${timeOff.lastDay} >= ${from})`.as('time_off'),
  }
}

interface ConflictInputs {
  nearbyShifts: string
  availability: string
  timeOff: string
}

function tradesWhere(db: Database, condition: SQL | undefined) {
  return db
    .select(tradeColumns)
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .innerJoin(location, eq(scheduleWeek.locationId, location.id))
    .where(condition)
}

/** The same rows, with what it takes to check `personId` on each shift. */
function tradesWithConflictsWhere(db: Database, condition: SQL | undefined, personId: SQL, scope: { publishedOnly: boolean }) {
  return db
    .select({ ...tradeColumns, ...conflictInputs(personId, scope) })
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .innerJoin(location, eq(scheduleWeek.locationId, location.id))
    .where(condition)
}

type TradeRow = Awaited<ReturnType<typeof tradesWhere>>[number]
type StandingRow = Pick<TradeRow, keyof typeof standingColumns>

const partiesOf = (row: Pick<StandingRow, 'state' | 'fromPersonId' | 'fromRole' | 'toPersonId' | 'takerId' | 'takerRole'>) => ({
  state: row.state,
  fromPersonId: row.fromPersonId,
  fromRole: row.fromRole,
  toPersonId: row.toPersonId,
  takerId: row.takerId,
  takerRole: row.takerRole,
})

const shiftOf = (row: Pick<StandingRow, 'shiftId' | 'date' | 'starts' | 'ends'>) => ({ id: row.shiftId, date: row.date, starts: row.starts, ends: row.ends })

/** Whether the offer stands for the shift it names: still the offering person's, on a published week. */
const stillStands = (row: { shiftPersonId: string; fromPersonId: string; published: number | boolean }) =>
  row.shiftPersonId === row.fromPersonId && Boolean(row.published)

/** What the person may do to the trade now. Nothing once it has ended, even if nothing has written that yet. */
function actionsFor(viewer: Viewer, row: StandingRow, timeZone: string, now: Date): TradeAction[] {
  const state = currentState(row, timeZone, now)
  if (!OPEN_STATES.includes(state) || !stillStands(row)) return []
  return TRADE_ACTIONS.filter((action) => nextTradeState(state, action) !== null && mayActOnTrade(viewer, partiesOf(row), action))
}

/** The conflicts `personId` would have working the row's shift. */
function conflictsOn(row: StandingRow & ConflictInputs, personId: string): Conflict[] {
  return findConflicts([{ ...shiftOf(row), personId }], {
    shifts: JSON.parse(row.nearbyShifts) as ConflictShift[],
    rules: JSON.parse(row.availability) as AvailabilityRule[],
    timeOff: JSON.parse(row.timeOff) as ApprovedTimeOff[],
  })
}

/** Whether an offer belongs in the person's open shifts: it still stands, and one made to anyone only if they are free to work it. */
function openTo(row: StandingRow, conflicts: Conflict[], timeZone: string, now: Date): boolean {
  return currentState(row, timeZone, now) === 'offered' && stillStands(row) && (row.toPersonId !== null || conflicts.length === 0)
}

function view(viewer: Viewer, row: TradeRow, timeZone: string, now: Date, conflicts: Conflict[] = []): TradeView {
  return {
    id: row.id,
    state: currentState(row, timeZone, now),
    shift: {
      id: row.shiftId,
      date: row.date,
      starts: row.starts,
      ends: row.ends,
      note: row.shiftNote,
      locationId: row.locationId,
      locationName: row.locationName,
    },
    from: { id: row.fromPersonId, displayName: row.fromName },
    to: row.toPersonId ? { id: row.toPersonId, displayName: row.toName ?? '' } : null,
    taker: row.takerId ? { id: row.takerId, displayName: row.takerName ?? '' } : null,
    note: row.note,
    decidedByName: row.decidedByName,
    decisionNote: row.decisionNote,
    updatedAt: row.updatedAt,
    actions: actionsFor(viewer, row, timeZone, now),
    conflicts,
  }
}

const bySoonest = (a: TradeView, b: TradeView) => a.shift.date.localeCompare(b.shift.date) || a.shift.starts - b.shift.starts

/** The writes that move a trade from the state it was read in. Each names that state, and its audit record follows only if it landed. */
function transition(
  db: Database,
  actor: Pick<Viewer, 'personId'> | null,
  row: Pick<TradeRow, 'id' | 'state' | 'shiftId' | 'fromPersonId' | 'takerId'>,
  event: TradeEvent,
  set: Partial<typeof trade.$inferInsert> = {},
  also?: SQL,
): Statement[] {
  const next = nextTradeState(row.state, event)
  if (!next) throw new Error(`A trade cannot ${event} from ${row.state}`)
  return [
    db
      .update(trade)
      .set({ ...set, state: next, updatedAt: utcNow })
      .where(and(eq(trade.id, row.id), eq(trade.state, row.state), also))
      .returning({ id: trade.id, state: trade.state }),
    auditIfChanged(db, actor, {
      action: AUDIT_ACTIONS[event],
      entity: 'trade',
      entityId: row.id,
      detail: { shiftId: row.shiftId, fromPersonId: row.fromPersonId, takerId: set.takerId ?? row.takerId, from: row.state },
    }),
  ]
}

/** At most this many trades end in one go, which keeps a batch small. The next tick takes the rest. */
const LAPSE_LIMIT = 40

/** Writes the end of every open trade whose shift has changed or started. Safe to run any number of times. */
export async function endLapsedTrades(db: Database, timeZone: string, now: Date): Promise<number> {
  const rows = await db
    .select({
      id: trade.id,
      state: trade.state,
      shiftId: trade.shiftId,
      shiftVersion: trade.shiftVersion,
      fromPersonId: trade.fromPersonId,
      takerId: trade.takerId,
      version: shift.version,
      date: shift.date,
      starts: shift.starts,
      ends: shift.ends,
    })
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    // A shift dated after today has not started yet.
    .where(and(inArray(trade.state, OPEN_STATES), or(ne(shift.version, trade.shiftVersion), lte(shift.date, todayIn(timeZone, now)))))
    .orderBy(asc(shift.date))
    .limit(LAPSE_LIMIT)
  const ended = rows.flatMap((row) => {
    const event = lapse(row, timeZone, now)
    return event ? [transition(db, null, row, event)] : []
  })
  if (ended.length === 0) return 0
  await db.batch(ended.flat() as [Statement, ...Statement[]])
  return ended.length
}

/** The scheduled job. */
export async function endTradesOnTick(env: Env, now: Date): Promise<void> {
  const db = database(env)
  const row = await db.select({ timeZone: business.timeZone, modules: business.modules }).from(business).get()
  if (row?.modules.includes('trades')) await endLapsedTrades(db, row.timeZone, now)
}

/** How long a closed trade stays in the lists of the people in it. */
const RECENT_DAYS = 14
const LIST_LIMIT = 100

/** The shift is as it was when offered. */
const unchanged = sql`${shift.version} = ${trade.shiftVersion}`

/** Offers the person could take. A shift dated today may have started, which the clock decides after the read. */
const offeredTo = (me: string, today: IsoDate) =>
  and(
    eq(trade.state, 'offered'),
    ne(trade.fromPersonId, me),
    or(isNull(trade.toPersonId), eq(trade.toPersonId, me)),
    eq(scheduleWeek.state, 'published'),
    unchanged,
    gte(shift.date, today),
  )

/** Taken trades waiting for a manager. */
const awaitingAnswer = (today: IsoDate) => and(eq(trade.state, 'accepted'), unchanged, gte(shift.date, today))

/** Everything the trades page shows the signed-in person, in one round trip. An offer to anyone is shown only to people free to work it. */
export async function listTrades(db: Database, viewer: Viewer, timeZone: string, now: Date): Promise<TradesResponse> {
  const today = todayIn(timeZone, now)
  const me = viewer.personId
  const recent = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString()
  const managerRows = roleAtLeast(viewer.role, 'manager') ? LIST_LIMIT : 0

  const [available, mine, waiting] = await db.batch([
    tradesWithConflictsWhere(db, offeredTo(me, today), sql`${me}`, { publishedOnly: true }).limit(LIST_LIMIT),
    tradesWhere(db, and(or(eq(trade.fromPersonId, me), eq(trade.takerId, me)), or(inArray(trade.state, OPEN_STATES), gte(trade.updatedAt, recent)))).limit(
      LIST_LIMIT,
    ),
    tradesWithConflictsWhere(db, awaitingAnswer(today), sql`${trade.takerId}`, { publishedOnly: false }).limit(managerRows),
  ])

  return {
    today,
    available: available
      .flatMap((row) => {
        const conflicts = conflictsOn(row, me)
        return openTo(row, conflicts, timeZone, now) ? [view(viewer, row, timeZone, now, conflicts)] : []
      })
      .toSorted(bySoonest),
    mine: mine
      .map((row) => view(viewer, row, timeZone, now))
      .toSorted((a, b) => Number(OPEN_STATES.includes(b.state)) - Number(OPEN_STATES.includes(a.state)) || bySoonest(a, b)),
    waiting: waiting
      .filter((row) => currentState(row, timeZone, now) === 'accepted')
      .map((row) => view(viewer, row, timeZone, now, row.takerId ? conflictsOn(row, row.takerId) : []))
      .toSorted(bySoonest),
  }
}

/**
 * The read behind the navigation's trades count: offers the person may take,
 * and for a manager the trades they can answer. It writes nothing, so the
 * pulse runs it in one batch with the other counts. `countTrades` finishes it.
 */
export function tradeCountQuery(db: Database, viewer: Viewer, today: IsoDate) {
  const me = viewer.personId
  return db
    .select({ ...standingColumns, ...conflictInputs(sql`${me}`, { publishedOnly: true }) })
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(and(inArray(trade.state, OPEN_STATES), or(offeredTo(me, today), roleAtLeast(viewer.role, 'manager') ? awaitingAnswer(today) : undefined)))
    .limit(2 * LIST_LIMIT)
}

/** The trades count from the rows of `tradeCountQuery`, by the same rules as the lists. */
export function countTrades(rows: Awaited<ReturnType<typeof tradeCountQuery>>, viewer: Viewer, timeZone: string, now: Date): number {
  return rows.filter((row) =>
    row.state === 'offered' ? openTo(row, conflictsOn(row, viewer.personId), timeZone, now) : actionsFor(viewer, row, timeZone, now).includes('approve'),
  ).length
}

async function shiftForOffer(db: Database, viewer: Viewer, shiftId: string, timeZone: string, now: Date) {
  const row = await db
    .select({
      id: shift.id,
      personId: shift.personId,
      date: shift.date,
      starts: shift.starts,
      ends: shift.ends,
      version: shift.version,
      weekState: scheduleWeek.state,
      open: { id: trade.id, state: trade.state, shiftVersion: trade.shiftVersion, fromPersonId: trade.fromPersonId, takerId: trade.takerId },
    })
    .from(shift)
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .leftJoin(trade, and(eq(trade.shiftId, shift.id), inArray(trade.state, OPEN_STATES)))
    .where(eq(shift.id, shiftId))
    .get()
  // Staff never see a draft week, so its shifts are answered as missing.
  if (!row || (row.weekState !== 'published' && row.personId !== viewer.personId)) {
    return refused(404, 'not_found', 'That shift no longer exists. Reload to see the latest schedule.', 'shiftId')
  }
  if (row.personId !== viewer.personId) return refused(403, 'forbidden', 'You can only offer your own shifts.', 'shiftId')
  if (row.weekState !== 'published') return refused(409, 'not_published', 'This shift is not on the published schedule yet.', 'shiftId')
  if (hasStarted(row, timeZone, now)) return refused(409, 'started', 'This shift has already started, so it cannot be offered.', 'shiftId')
  return { ok: true as const, value: row }
}

/** Coworkers who could work one of the signed-in person's shifts, to offer it to by name. */
export async function freeCoworkers(
  db: Database,
  viewer: Viewer,
  shiftId: string,
  timeZone: string,
  now: Date,
): Promise<TradeOutcome<TradeCoworkersResponse>> {
  const found = await shiftForOffer(db, viewer, shiftId, timeZone, now)
  if (!found.ok) return found
  const subject = found.value
  const [people, nearby, rules, daysOff] = await db.batch([
    db
      .select({ id: person.id, displayName: person.displayName })
      .from(person)
      .where(and(ne(person.state, 'removed'), ne(person.id, viewer.personId)))
      .orderBy(asc(person.displayName)),
    db
      .select({ id: shift.id, personId: shift.personId, date: shift.date, starts: shift.starts, ends: shift.ends })
      .from(shift)
      .where(and(gte(shift.date, addDays(subject.date, -1)), lte(shift.date, addDays(subject.date, 1)), onPublishedWeek(shift.weekId))),
    availabilityOf(db),
    approvedTimeOffBetween(db, addDays(subject.date, -1), addDays(subject.date, 1)),
  ])
  const context = { shifts: nearby, rules, timeOff: daysOff }
  const coworkers = people.filter((member) => findConflicts([{ ...subject, personId: member.id }], context).length === 0)
  return { ok: true, value: { coworkers } }
}

/** Offers one of the signed-in person's shifts to a named coworker, or to anyone free to work it. */
export async function offerShift(
  db: Database,
  viewer: Viewer,
  input: TradeOfferInput,
  timeZone: string,
  now: Date,
): Promise<TradeOutcome<TradeSaved>> {
  const found = await shiftForOffer(db, viewer, input.shiftId, timeZone, now)
  if (!found.ok) return found
  const subject = found.value
  if (input.toPersonId) {
    const to = await db.select({ state: person.state }).from(person).where(eq(person.id, input.toPersonId)).get()
    if (!to || to.state === 'removed' || input.toPersonId === viewer.personId) {
      return refused(400, 'invalid', 'Choose a coworker from the list.', 'toPersonId')
    }
    if ((await conflictsIfWorkedBy(db, subject, input.toPersonId)).length > 0) {
      return refused(409, 'conflicts', 'That coworker is not free to work this shift. Choose someone else, or offer it to anyone.', 'toPersonId')
    }
  }

  // An open trade for the shift as it was before an edit has ended, though nothing may have written that yet.
  const ended = subject.open && subject.open.shiftVersion !== subject.version ? transition(db, null, { ...subject.open, shiftId: subject.id }, 'shift_changed') : []
  const id = crypto.randomUUID()
  const statements: Statement[] = [
    ...ended,
    db
      .insert(trade)
      .select(
        sql`SELECT ${id}, ${subject.id}, ${subject.version}, ${viewer.personId}, ${input.toPersonId}, NULL, ${input.note}, 'offered', NULL, NULL, NULL, ${utcNow}, ${utcNow}
          WHERE NOT EXISTS (SELECT 1 FROM trade WHERE shift_id = ${subject.id} AND state IN ('offered', 'accepted'))
            AND EXISTS (SELECT 1 FROM shift WHERE id = ${subject.id} AND person_id = ${viewer.personId} AND version = ${subject.version})`,
      )
      .returning({ id: trade.id, state: trade.state }),
    auditIfChanged(db, viewer, {
      action: 'trade.offered',
      entity: 'trade',
      entityId: id,
      detail: { shiftId: subject.id, toPersonId: input.toPersonId },
    }),
  ]
  const results = await db.batch(statements as [Statement, ...Statement[]])
  const row = (results[ended.length] as TradeSaved[])[0]
  if (!row) return refused(409, 'already_offered', 'This shift is already on offer. Cancel that offer first to change it.', 'shiftId')
  return { ok: true, value: row }
}

/**
 * One trade as a step on it needs it: the trade, the two roles that decide
 * who may act, and the shift and week an approval updates, in one read.
 */
async function tradeById(db: Database, id: string) {
  const found = await db
    .select({
      trade: {
        id: trade.id,
        state: trade.state,
        shiftId: trade.shiftId,
        shiftVersion: trade.shiftVersion,
        fromPersonId: trade.fromPersonId,
        toPersonId: trade.toPersonId,
        takerId: trade.takerId,
      },
      fromRole: sql<Role>`${roleOf(trade.fromPersonId)}`.as('from_role'),
      takerRole: sql<Role | null>`${roleOf(trade.takerId)}`.as('taker_role'),
      shift,
      week: scheduleWeek,
    })
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    .innerJoin(scheduleWeek, eq(shift.weekId, scheduleWeek.id))
    .where(eq(trade.id, id))
    .get()
  if (!found) return undefined
  const { shift: before, week } = found
  const published = week.state === 'published'
  const shiftInWeek: ShiftInWeek = { before, week: { weekId: week.id, locationId: week.locationId, weekStart: week.weekStart }, published }
  return {
    ...found.trade,
    fromRole: found.fromRole,
    takerRole: found.takerRole,
    shiftPersonId: before.personId,
    version: before.version,
    date: before.date,
    starts: before.starts,
    ends: before.ends,
    published,
    shiftInWeek,
  }
}

type ActionRow = NonNullable<Awaited<ReturnType<typeof tradeById>>>

/** Why a write that named the state it read changed nothing: someone else got there first, or the shift changed. */
async function lost(db: Database, id: string): Promise<TradeOutcome<never>> {
  const now = await db
    .select({ state: trade.state, shiftVersion: trade.shiftVersion, version: shift.version })
    .from(trade)
    .innerJoin(shift, eq(trade.shiftId, shift.id))
    .where(eq(trade.id, id))
    .get()
  if (!now) return NOT_FOUND
  if (OPEN_STATES.includes(now.state) && now.version !== now.shiftVersion) return SHIFT_CHANGED
  return refused(409, 'stale', `Someone else just changed this trade. ${ALREADY[now.state]}`)
}

/**
 * Checks shared by every step a person takes: the trade exists, the person
 * may take the step, and the state allows it. An open trade whose shift has
 * changed or started has ended: that is written on the spot and refused.
 */
async function prepare(db: Database, viewer: Viewer, id: string, action: TradeAction, timeZone: string, now: Date): Promise<TradeOutcome<ActionRow>> {
  const row = await tradeById(db, id)
  if (!row) return NOT_FOUND
  if (!mayActOnTrade(viewer, partiesOf(row), action)) return FORBIDDEN
  if (!nextTradeState(row.state, action)) return refused(409, 'not_allowed', ALREADY[row.state])
  const lapsed = lapse(row, timeZone, now)
  if (lapsed) {
    await db.batch(transition(db, null, row, lapsed) as [Statement, ...Statement[]])
    return lapsed === 'expire' ? EXPIRED : SHIFT_CHANGED
  }
  if ((action === 'accept' || action === 'approve') && !stillStands(row)) {
    return refused(409, 'stale', 'This shift is not on the published schedule right now. Reload to see the latest.')
  }
  return { ok: true, value: row }
}

/** Takes an offered shift. A person with a conflict cannot take it: only a manager may schedule someone over one. */
export async function acceptTrade(db: Database, viewer: Viewer, id: string, timeZone: string, now: Date): Promise<TradeOutcome<TradeSaved>> {
  const found = await prepare(db, viewer, id, 'accept', timeZone, now)
  if (!found.ok) return found
  const row = found.value
  const conflicts = await conflictsIfWorkedBy(db, shiftOf(row), viewer.personId)
  if (conflicts.length > 0) {
    const reasons = conflicts.map((conflict) => conflictReason(conflict, viewer.displayName, 'en-US')).join(' ')
    return { ok: false, refusal: { status: 409, code: 'conflicts', message: `You cannot take this shift. ${reasons}`, conflicts } }
  }
  const [updated] = await db.batch(
    transition(
      db,
      viewer,
      row,
      'accept',
      { takerId: viewer.personId },
      // The shift must still be the one that was offered, to the person who offered it.
      sql`EXISTS (SELECT 1 FROM shift WHERE id = ${row.shiftId} AND person_id = ${row.fromPersonId} AND version = ${row.shiftVersion})`,
    ) as [Statement, ...Statement[]],
  )
  const saved = (updated as TradeSaved[])[0]
  return saved ? { ok: true, value: saved } : lost(db, id)
}

/**
 * Approves an accepted trade, which moves the shift to the taker through
 * `updateShift`, so it gets the same conflict check, version bump and task
 * handling as any other change. The trade and the shift change in one batch,
 * and only while the shift is at the version that was offered and taken.
 * A conflict of the taker is refused with the list, and the manager may
 * approve again with `override` to schedule them over it.
 */
async function approve(db: Database, viewer: Viewer, row: ActionRow, input: TradeDecisionInput): Promise<TradeOutcome<TradeSaved>> {
  const takerId = row.takerId as string
  const accepted = sql`EXISTS (SELECT 1 FROM trade WHERE id = ${row.id} AND state = 'accepted' AND taker_id = ${takerId})`
  const moved = sql`EXISTS (SELECT 1 FROM shift WHERE id = ${row.shiftId} AND person_id = ${takerId} AND version = ${row.shiftVersion + 1})`
  const decision = { decidedBy: viewer.personId, decidedAt: isoNow(), decisionNote: input.note }
  const { before } = row.shiftInWeek
  const outcome = await updateShiftAsRead(
    db,
    viewer,
    row.shiftInWeek,
    { version: row.shiftVersion, personId: takerId, date: before.date, starts: before.starts, ends: before.ends, note: before.note, override: input.override },
    { requires: accepted, after: transition(db, viewer, row, 'approve', decision, moved) },
  )
  if (outcome.ok) return { ok: true, value: { id: row.id, state: 'approved' } }
  if (outcome.refusal.code === 'stale') return lost(db, row.id)
  if (outcome.refusal.code === 'conflicts') {
    return { ok: false, refusal: { ...outcome.refusal, message: `${outcome.refusal.message} Approve anyway to schedule them over it.` } }
  }
  return outcome
}

/** Approves, declines or cancels a trade, for whoever may. */
export async function decideTrade(
  db: Database,
  viewer: Viewer,
  id: string,
  action: Exclude<TradeAction, 'accept'>,
  input: TradeDecisionInput,
  timeZone: string,
  clock: Date,
): Promise<TradeOutcome<TradeSaved>> {
  const found = await prepare(db, viewer, id, action, timeZone, clock)
  if (!found.ok) return found
  const row = found.value
  if (action === 'approve') return approve(db, viewer, row, input)
  const set = action === 'decline' ? { decidedBy: viewer.personId, decidedAt: isoNow(), decisionNote: input.note } : {}
  const [updated] = await db.batch(transition(db, viewer, row, action, set) as [Statement, ...Statement[]])
  const saved = (updated as TradeSaved[])[0]
  return saved ? { ok: true, value: saved } : lost(db, id)
}
